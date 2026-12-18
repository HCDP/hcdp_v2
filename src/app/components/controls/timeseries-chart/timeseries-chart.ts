import {
  Component,
  ChangeDetectionStrategy,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TitleCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { DateTime } from 'luxon';
import Plotly, {
  Annotations,
  Config,
  Data,
  Datum,
  Layout,
  ModeBarButtonAny,
  PlotRelayoutEvent,
  PlotlyHTMLElement,
  Shape,
} from 'plotly.js-gl2d-dist-min';

import { HCDPTimeseriesData } from '../../../models/datasets/timeseries';
import { Period } from '../../../models/datasets/time';
import { Statistics } from '../../../models/general/stats';
import { ThrottleHandler } from '../../../models/util/util';
import { DatetimeSelector } from '../datetime-selector/datetime-selector';

type DataStreamMap = Map< DateTime, number > | null;
type ChartDivRef = ElementRef< HTMLDivElement >;
type PartialLayout = Partial< Layout >;
type PartialConfig = Partial< Config >;
type PartialShape = Partial< Shape >;
type PartialAnnotation = Partial< Annotations >;
type RotatedAnnotation = Omit< PartialAnnotation, 'textangle' > & {
  textangle?: number;
};
type StyledLayout = PartialLayout & {
  modebar?: {
    bgcolor?: string;
    color?: string;
    activecolor?: string;
    orientation?: 'h' | 'v';
  };
};
type DateLabelState = 'hidden' | 'left' | 'right';

interface ProcessedTimeseries {
  plotX: string[];
  plotY: (number | null)[];
  hoverLabels: (string | null)[] | null;
  fillX: (string | null)[];
  fillY: (number | null)[];
  minPlotlyMs: number | null;
  maxPlotlyMs: number | null;
  statsTs: Float64Array;
  statsVals: Float64Array;
}

const HST_ZONE = 'Pacific/Honolulu';
const HST_OFFSET_MS = -10 * 60 * 60 * 1000;
const CUSTOM_FORMAT_LIMIT = 50_000;
const COMPACT_DATE_DASH = '6px,3px' as unknown as 'dash';
const COMPACT_SPIKE_DASH = '4px,3px' as unknown as 'dash';
const CHART_FONT_FAMILY = 'Roboto, "Helvetica Neue", Arial, sans-serif';

@Component({
  selector: 'app-timeseries-chart',
  imports: [
    DatetimeSelector,
    TitleCasePipe,
    MatButtonModule,
    MatCheckboxModule,
    FormsModule,
  ],
  templateUrl: './timeseries-chart.html',
  styleUrl: './timeseries-chart.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimeseriesChart {
  private readonly destroyRef = inject(DestroyRef);
  private readonly chartContainer = viewChild.required< ChartDivRef >('chartContainer');

  timeseriesData = input.required< HCDPTimeseriesData >();
  dataStream = input.required< DataStreamMap >();
  dataLabel = input.required< string >();
  date = input.required< DateTime >();
  downloadName = input< string >('Location');

  showDateLine = signal< boolean >(true);

  startDate = linkedSignal(() => this.timeseriesData().start);
  endDate = linkedSignal(() => this.timeseriesData().end);

  viewportStats = output< Statistics >();

  private readonly dataZoomThrottle = new ThrottleHandler(250);
  private plotEl?: PlotlyHTMLElement;
  private resizeObserver?: ResizeObserver;
  private intersectionObserver?: IntersectionObserver;

  private isDestroyed = false;
  private isContainerInitialized = false;
  private hasPlotEventListeners = false;
  private isRendering = false;
  private pendingFullRender = false;
  private pendingOverlaySync = false;
  private pendingRangeSync = false;
  private resizeRafId?: number;
  private lastRenderedWidth = 0;
  private lastRenderedHeight = 0;
  private lastProcessedRef?: ProcessedTimeseries;

  private isClampingZoom = false;

  // Authoritative range state (in HST wall-clock ms) + rAF coalescing
  private activeRange?: [number, number];
  private pendingRange?: [number, number];
  private rangeRafId?: number;
  private isRelayoutInFlight = false;

  private lastDateLabelState: DateLabelState = 'hidden';

  // Custom pan drag state
  private isPanning = false;
  private panLastX = 0;
  private panPlotWidth = 1;
  private panSpan = 0;

  private lastSyncedStartMs?: number;
  private lastSyncedEndMs?: number;

  zoomPeriods = computed(() => {
    const periods: Period[] = [];
    let nextPeriod = this.timeseriesData().period.getHigherOrder();
    while(nextPeriod !== null) {
      periods.push(nextPeriod);
      nextPeriod = nextPeriod.getHigherOrder();
    }
    return periods;
  });

  private readonly processedData = computed< ProcessedTimeseries >(() => {
    const rawMap = this.dataStream();
    const tsData = this.timeseriesData();
    const { period } = tsData;

    if(!rawMap || rawMap.size === 0) {
      return {
        plotX: [],
        plotY: [],
        hoverLabels: null,
        fillX: [],
        fillY: [],
        minPlotlyMs: null,
        maxPlotlyMs: null,
        statsTs: new Float64Array(0),
        statsVals: new Float64Array(0),
      };
    }

    const sorted: { ms: number; plotlyMs: number; plotStr: string; val: number }[] = [];
    for(const [dt, val] of rawMap.entries()) {
      const ms = dt.toMillis();
      const plotlyMs = ms + HST_OFFSET_MS;
      sorted.push({
        ms,
        plotlyMs,
        plotStr: this.plotlyMsToStr(plotlyMs),
        val,
      });
    }
    sorted.sort((a, b) => a.ms - b.ms);

    const expectedIntervalMs = period.valueOf();
    const gapThresholdMs = expectedIntervalMs * 1.5;
    const useCustomHover = sorted.length <= CUSTOM_FORMAT_LIMIT;

    const plotX: string[] = [];
    const plotY: (number | null)[] = [];
    const hoverLabels: (string | null)[] | null = useCustomHover ? [] : null;
    const validTs: number[] = [];
    const validVals: number[] = [];
    let minVal = Infinity;

    for(let i = 0; i < sorted.length; i++) {
      const { ms, plotlyMs, plotStr, val } = sorted[i];
      const numericVal = Number(val);
      const isValid = val !== null && val !== undefined && !Number.isNaN(numericVal);

      plotX.push(plotStr);
      plotY.push(isValid ? numericVal : null);
      if(hoverLabels) {
        hoverLabels.push(isValid ? tsData.formatMs(ms, 'locale') : null);
      }

      if(isValid) {
        validTs.push(ms);
        validVals.push(numericVal);
        if(numericVal < minVal) {
          minVal = numericVal;
        }
      }

      if(i < sorted.length - 1) {
        const nextMs = sorted[i + 1].ms;
        if(nextMs - ms > gapThresholdMs) {
          plotX.push(this.plotlyMsToStr(plotlyMs + expectedIntervalMs));
          plotY.push(null);
          if(hoverLabels) {
            hoverLabels.push(null);
          }
        }
      }
    }

    const fillBase = Number.isFinite(minVal) ? Math.min(0, minVal) : 0;
    const fillX: (string | null)[] = [];
    const fillY: (number | null)[] = [];

    let inPoly = false;
    let hasPrevValid = false;
    let prevValidMs = 0;
    let prevValidStr = '';
    let prevValidVal = 0;

    const closePoly = () => {
      if(!inPoly) {
        return;
      }
      if(prevValidVal > fillBase) {
        fillX.push(prevValidStr);
        fillY.push(fillBase);
      }
      fillX.push(null);
      fillY.push(null);
      inPoly = false;
    };

    for(let i = 0; i < sorted.length; i++) {
      const { ms, plotStr, val } = sorted[i];
      const numericVal = Number(val);
      const isValid = val !== null && val !== undefined && !Number.isNaN(numericVal);

      if(!isValid) {
        closePoly();
        hasPrevValid = false;
        continue;
      }

      if(hasPrevValid && ms - prevValidMs > gapThresholdMs) {
        closePoly();
        hasPrevValid = false;
      }

      if(hasPrevValid) {
        if(prevValidVal > fillBase || numericVal > fillBase) {
          if(!inPoly) {
            fillX.push(prevValidStr);
            fillY.push(fillBase);
            if(prevValidVal > fillBase) {
              fillX.push(prevValidStr);
              fillY.push(prevValidVal);
            }
            inPoly = true;
          }

          fillX.push(plotStr);
          fillY.push(numericVal);

          if(numericVal <= fillBase) {
            fillX.push(null);
            fillY.push(null);
            inPoly = false;
          }
        }
      }

      prevValidMs = ms;
      prevValidStr = plotStr;
      prevValidVal = numericVal;
      hasPrevValid = true;
    }

    closePoly();

    if(fillX.length > 0 && fillX[fillX.length - 1] === null) {
      fillX.pop();
      fillY.pop();
    }

    return {
      plotX,
      plotY,
      hoverLabels,
      fillX,
      fillY,
      minPlotlyMs: sorted.length > 0 ? sorted[0].plotlyMs : null,
      maxPlotlyMs: sorted.length > 0 ? sorted[sorted.length - 1].plotlyMs : null,
      statsTs: Float64Array.from(validTs),
      statsVals: Float64Array.from(validVals),
    };
  });

  constructor() {
    effect(() => {
      const el = this.chartContainer().nativeElement;
      const data = this.processedData();
      this.dataLabel();

      this.ensureContainerObservers(el);

      const isNewDataset = data !== this.lastProcessedRef;
      this.lastProcessedRef = data;

      if(isNewDataset) {
        this.stopPan();
        this.pendingRange = undefined;
        this.pendingRangeSync = false;
        if(this.rangeRafId !== undefined) {
          cancelAnimationFrame(this.rangeRafId);
          this.rangeRafId = undefined;
        }

        const hasBounds = data.minPlotlyMs !== null && data.maxPlotlyMs !== null;
        this.activeRange = hasBounds
          ? [data.minPlotlyMs as number, data.maxPlotlyMs as number]
          : undefined;

        if(data.statsTs.length > 0) {
          untracked(() => {
            this.updateViewportStats(
              data.statsTs[0],
              data.statsTs[data.statsTs.length - 1]
            );
          });
        }
        else {
          const initStart = untracked(() => this.startDate());
          const initEnd = untracked(() => this.endDate());
          this.lastSyncedStartMs = initStart?.toMillis();
          this.lastSyncedEndMs = initEnd?.toMillis();
        }
      }

      if(!this.canRenderContainer(el)) {
        this.pendingFullRender = true;
        return;
      }

      void this.triggerRender();
    });

    effect(() => {
      const targetDate = this.date();
      const isVisible = this.showDateLine();
      const el = this.chartContainer().nativeElement;

      if(!this.plotEl || this.pendingFullRender || !this.canRenderContainer(el)) {
        this.pendingOverlaySync = true;
        return;
      }

      this.pendingOverlaySync = false;
      const { shapes, annotations, labelState } = this.buildDateLineOverlay(
        targetDate,
        isVisible,
        this.activeRange
      );
      this.lastDateLabelState = labelState;
      void Plotly.relayout(this.plotEl, { shapes, annotations });
    });

    effect(() => {
      const start = this.startDate();
      const end = this.endDate();

      if(!start || !end) {
        return;
      }

      const startMs = start.toMillis();
      const endMs = end.toMillis();

      if(startMs === this.lastSyncedStartMs && endMs === this.lastSyncedEndMs) {
        return;
      }

      const [clampedStart, clampedEnd] = this.clampPlotlyRange(
        this.toPlotlyMs(start),
        this.toPlotlyMs(end)
      );

      this.lastSyncedStartMs = startMs;
      this.lastSyncedEndMs = endMs;
      this.activeRange = [clampedStart, clampedEnd];

      untracked(() => {
        this.updateViewportStats(
          this.fromPlotlyMs(clampedStart),
          this.fromPlotlyMs(clampedEnd)
        );
      });

      const el = this.chartContainer().nativeElement;
      if(!this.plotEl || this.pendingFullRender || !this.canRenderContainer(el)) {
        this.pendingRangeSync = true;
        return;
      }

      this.pendingRangeSync = false;
      this.scheduleRangeRelayout(this.activeRange);
    });

    this.destroyRef.onDestroy(() => {
      this.isDestroyed = true;
      this.stopPan();
      const container = this.chartContainer().nativeElement;
      container.removeEventListener('wheel', this.onWheel);
      container.removeEventListener('mousedown', this.onMouseDown, true);
      container.removeEventListener('dblclick', this.onDblClick, true);
      if(this.rangeRafId !== undefined) {
        cancelAnimationFrame(this.rangeRafId);
        this.rangeRafId = undefined;
      }
      if(this.resizeRafId !== undefined) {
        cancelAnimationFrame(this.resizeRafId);
        this.resizeRafId = undefined;
      }
      this.resizeObserver?.disconnect();
      this.intersectionObserver?.disconnect();
      if(this.plotEl) {
        Plotly.purge(this.plotEl);
        this.plotEl = undefined;
      }
    });
  }

  zoomToAll() {
    const { minPlotlyMs, maxPlotlyMs, statsTs } = this.processedData();
    if(minPlotlyMs === null || maxPlotlyMs === null) {
      return;
    }

    this.activeRange = [minPlotlyMs, maxPlotlyMs];

    if(statsTs.length > 0) {
      this.updateViewportStats(statsTs[0], statsTs[statsTs.length - 1]);
    }

    const el = this.chartContainer().nativeElement;
    if(!this.plotEl || this.pendingFullRender || !this.canRenderContainer(el)) {
      this.pendingRangeSync = true;
      return;
    }

    this.pendingRangeSync = false;
    this.scheduleRangeRelayout(this.activeRange);
  }

  zoomTo(period: Period) {
    const targetDate = this.date().setZone(HST_ZONE);
    const unit = period.unit;

    const start = targetDate.startOf(unit);
    const end = targetDate.endOf(unit);

    const [clampedStart, clampedEnd] = this.clampPlotlyRange(
      this.toPlotlyMs(start),
      this.toPlotlyMs(end)
    );

    this.activeRange = [clampedStart, clampedEnd];

    this.updateViewportStats(
      this.fromPlotlyMs(clampedStart),
      this.fromPlotlyMs(clampedEnd)
    );

    const el = this.chartContainer().nativeElement;
    if(!this.plotEl || this.pendingFullRender || !this.canRenderContainer(el)) {
      this.pendingRangeSync = true;
      return;
    }

    this.pendingRangeSync = false;
    this.scheduleRangeRelayout(this.activeRange);
  }

  private ensureContainerObservers(container: HTMLDivElement) {
    if(this.isContainerInitialized) {
      return;
    }
    this.isContainerInitialized = true;

    container.addEventListener('wheel', this.onWheel, { passive: false });
    container.addEventListener('mousedown', this.onMouseDown, true);
    container.addEventListener('dblclick', this.onDblClick, true);

    this.resizeObserver = new ResizeObserver(() => {
      this.scheduleVisibilityOrResizeCheck();
    });
    this.resizeObserver.observe(container);

    if(typeof IntersectionObserver !== 'undefined') {
      this.intersectionObserver = new IntersectionObserver((entries) => {
        for(const entry of entries) {
          if(entry.isIntersecting) {
            this.scheduleVisibilityOrResizeCheck();
          }
        }
      });
      this.intersectionObserver.observe(container);
    }
  }

  private canRenderContainer(el: HTMLElement): boolean {
    if(!el.isConnected || el.clientWidth <= 0 || el.getClientRects().length === 0) {
      return false;
    }
    const display = getComputedStyle(el).display;
    return Boolean(display && display !== 'none');
  }

  private scheduleVisibilityOrResizeCheck() {
    if(this.isDestroyed || this.resizeRafId !== undefined) {
      return;
    }

    this.resizeRafId = requestAnimationFrame(() => {
      this.resizeRafId = undefined;
      this.handleVisibilityOrResize();
    });
  }

  private handleVisibilityOrResize() {
    if(this.isDestroyed) {
      return;
    }

    const container = this.chartContainer().nativeElement;
    if(!this.canRenderContainer(container)) {
      this.lastRenderedWidth = 0;
      this.lastRenderedHeight = 0;
      if(!container.isConnected && this.plotEl) {
        this.pendingFullRender = true;
      }
      return;
    }

    if(this.pendingFullRender || !this.plotEl) {
      void this.triggerRender();
      return;
    }

    if(this.isRendering) {
      return;
    }

    const width = container.clientWidth;
    const height = container.clientHeight;
    if(height > 0 && (width !== this.lastRenderedWidth || height !== this.lastRenderedHeight)) {
      this.lastRenderedWidth = width;
      this.lastRenderedHeight = height;
      try {
        void Promise.resolve(Plotly.Plots.resize(this.plotEl)).catch(() => {});
      }
      catch {
        // Ignore transient hide mid-frame
      }
    }

    if(this.pendingOverlaySync || this.pendingRangeSync) {
      const update: Record< string, unknown > = {};

      if(this.pendingRangeSync && this.activeRange) {
        update['xaxis.autorange'] = false;
        update['xaxis.range'] = this.rangeToPlotlyStrs(this.activeRange);
      }

      const { shapes, annotations, labelState } = this.buildDateLineOverlay(
        this.date(),
        this.showDateLine(),
        this.activeRange
      );
      this.lastDateLabelState = labelState;
      update['shapes'] = shapes;
      update['annotations'] = annotations;

      this.pendingOverlaySync = false;
      this.pendingRangeSync = false;
      void Plotly.relayout(this.plotEl, update);
    }
  }

  private async triggerRender() {
    if(this.isDestroyed) {
      return;
    }

    const container = this.chartContainer().nativeElement;
    if(!this.canRenderContainer(container)) {
      this.pendingFullRender = true;
      return;
    }

    if(this.isRendering) {
      this.pendingFullRender = true;
      return;
    }

    this.isRendering = true;
    this.pendingFullRender = false;
    this.pendingOverlaySync = false;
    this.pendingRangeSync = false;

    try {
      await this.renderChart(
        container,
        untracked(() => this.processedData()),
        untracked(() => this.dataLabel()),
        untracked(() => this.date()),
        untracked(() => this.showDateLine())
      );
    }
    catch {
      this.pendingFullRender = true;
    }
    finally {
      this.isRendering = false;
      if(!this.isDestroyed) {
        if(!this.canRenderContainer(container)) {
          this.pendingFullRender = true;
        }
        else if(this.pendingFullRender) {
          void this.triggerRender();
        }
        else if(
          this.plotEl &&
          (container.clientWidth !== this.lastRenderedWidth ||
            container.clientHeight !== this.lastRenderedHeight)
        ) {
          this.scheduleVisibilityOrResizeCheck();
        }
      }
    }
  }

  private async renderChart(
    container: HTMLDivElement,
    processed: ProcessedTimeseries,
    label: string,
    targetDate: DateTime,
    showLine: boolean
  ) {
    const primaryColor = this.resolveThemeColor('--mat-sys-on-primary-container', '#1976d2');
    const areaFillColor = this.resolveThemeColor('--mat-sys-on-primary-container', '#1976d2', 0.22);
    const textColor = this.resolveThemeColor('--mat-sys-on-surface', '#333333');
    const crosshairColor = this.resolveThemeColor('--mat-sys-on-surface', '#111111', 0.85);
    const axisLineColor = this.resolveThemeColor('--mat-sys-outline-variant', '#333333');

    const hoverTemplate = processed.hoverLabels
      ? `%{customdata}<br>${label}: <b>%{y}</b><extra></extra>`
      : `%{x} HST<br>${label}: <b>%{y}</b><extra></extra>`;

    const traces: Data[] = [
      {
        type: 'scattergl',
        mode: 'none',
        x: processed.fillX as Datum[],
        y: processed.fillY,
        fill: 'toself',
        fillcolor: areaFillColor,
        hoverinfo: 'skip',
        showlegend: false,
      },
      {
        type: 'scattergl',
        mode: 'lines',
        name: label,
        x: processed.plotX,
        y: processed.plotY,
        ...(processed.hoverLabels ? { customdata: processed.hoverLabels as Datum[] } : {}),
        connectgaps: false,
        fill: 'none',
        line: {
          color: primaryColor,
          width: 1.5,
        },
        hovertemplate: hoverTemplate,
      },
    ];

    const hasBounds = processed.minPlotlyMs !== null && processed.maxPlotlyMs !== null;
    const defaultRange: [number, number] | undefined = hasBounds
      ? [processed.minPlotlyMs as number, processed.maxPlotlyMs as number]
      : undefined;
    const renderRange = this.activeRange ?? defaultRange;

    const { shapes, annotations, labelState } = this.buildDateLineOverlay(
      targetDate,
      showLine,
      renderRange
    );
    this.lastDateLabelState = labelState;

    const layout: StyledLayout = {
      autosize: true,
      dragmode: 'pan',
      hovermode: 'x',
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: 'rgba(0,0,0,0)',
      margin: { t: 60, l: 65, r: 40, b: 60 },
      font: { family: CHART_FONT_FAMILY, color: textColor },
      modebar: {
        bgcolor: '#ffffff',
        color: '#000000',
        activecolor: '#000000',
      },
      xaxis: {
        type: 'date',
        autorange: !renderRange,
        ...(renderRange ? { range: this.rangeToPlotlyStrs(renderRange) } : {}),
        title: { text: 'Timestamp (HST)', font: { size: 15, color: textColor }, standoff: 15 },
        linecolor: axisLineColor,
        tickfont: { color: textColor },
        showgrid: false,
        showspikes: true,
        spikemode: 'across',
        spikesnap: 'cursor',
        spikedash: COMPACT_SPIKE_DASH,
        spikethickness: 2,
        spikecolor: crosshairColor,
      },
      yaxis: {
        type: 'linear',
        autorange: true,
        fixedrange: true,
        title: { text: label, font: { size: 15, color: textColor }, standoff: 15 },
        tickfont: { color: textColor },
        gridcolor: axisLineColor,
        griddash: 'dash',
        zeroline: false,
        showspikes: true,
        spikemode: 'across',
        spikesnap: 'cursor',
        spikedash: COMPACT_SPIKE_DASH,
        spikethickness: 2,
        spikecolor: crosshairColor,
      },
      shapes,
      annotations,
      showlegend: false,
    };

    const gd = await Plotly.react(container, traces, layout as PartialLayout, this.buildConfig());

    if(this.isDestroyed) {
      Plotly.purge(gd);
      return;
    }

    this.plotEl = gd;
    this.activeRange = renderRange;
    this.lastRenderedWidth = container.clientWidth;
    this.lastRenderedHeight = container.clientHeight;

    if(!this.hasPlotEventListeners) {
      gd.on('plotly_relayout', (ev: PlotRelayoutEvent) => this.handleRelayout(ev));
      this.hasPlotEventListeners = true;
    }
  }

  private buildConfig(): PartialConfig {
    const resetZoomButton: ModeBarButtonAny = {
      name: 'Reset Zoom',
      title: 'Reset Zoom',
      icon: Plotly.Icons.home,
      click: () => this.zoomToAll(),
    };

    const exportPngButton: ModeBarButtonAny = {
      name: 'Export PNG',
      title: 'Export PNG',
      icon: Plotly.Icons.camera,
      click: (gd) => {
        const startStr = this.timeseriesData().formatDate(this.startDate());
        const endStr = this.timeseriesData().formatDate(this.endDate());
        const filename = `${this.downloadName()}_${startStr}_${endStr}`;

        void Plotly.downloadImage(gd, {
          format: 'png',
          filename,
          scale: window.devicePixelRatio || 1,
        });
      },
    };

    return {
      responsive: false,
      scrollZoom: false,
      displayModeBar: true,
      displaylogo: false,
      showSendToCloud: false,
      modeBarButtonsToRemove: [
        'toImage',
        'sendDataToCloud',
        'resetScale2d',
        'lasso2d',
        'select2d',
        'zoomIn2d',
        'zoomOut2d',
        'autoScale2d',
      ],
      modeBarButtonsToAdd: [resetZoomButton, exportPngButton],
    };
  }

  private readonly onMouseDown = (event: MouseEvent) => {
    if(event.button !== 0 || !this.plotEl) {
      return;
    }

    const target = event.target as Element | null;
    if(!target?.classList?.contains('nsewdrag')) {
      return;
    }

    const fullLayout = (this.plotEl as unknown as { _fullLayout?: any })._fullLayout;
    if(fullLayout?.dragmode !== 'pan') {
      return;
    }

    const { minPlotlyMs, maxPlotlyMs } = this.processedData();
    if(minPlotlyMs === null || maxPlotlyMs === null) {
      return;
    }

    const size = fullLayout?._size;
    if(!size || size.w <= 0) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const current = this.activeRange ?? this.readPlotlyAxisRange();
    if(!current) {
      return;
    }

    const span = current[1] - current[0];
    const maxSpan = maxPlotlyMs - minPlotlyMs;

    if(maxSpan <= 0 || span >= maxSpan - 1) {
      return;
    }

    this.isPanning = true;
    this.panLastX = event.clientX;
    this.panPlotWidth = size.w;
    this.panSpan = span;
    this.activeRange = [current[0], current[1]];

    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
  };

  private readonly onMouseMove = (event: MouseEvent) => {
    if(!this.isPanning || !this.activeRange) {
      return;
    }

    const { minPlotlyMs, maxPlotlyMs } = this.processedData();
    if(minPlotlyMs === null || maxPlotlyMs === null) {
      return;
    }

    const dxPx = event.clientX - this.panLastX;
    this.panLastX = event.clientX;
    if(dxPx === 0) {
      return;
    }

    const [curStart] = this.activeRange;
    const deltaMs = -(dxPx / this.panPlotWidth) * this.panSpan;

    const maxStart = maxPlotlyMs - this.panSpan;
    const nextStart = Math.max(minPlotlyMs, Math.min(maxStart, curStart + deltaMs));
    const nextEnd = nextStart + this.panSpan;

    if(Math.abs(nextStart - curStart) < 0.5) {
      return;
    }

    this.activeRange = [nextStart, nextEnd];
    this.scheduleRangeRelayout(this.activeRange);
  };

  private readonly onMouseUp = () => {
    if(!this.isPanning) {
      return;
    }
    const finalRange = this.activeRange;
    this.stopPan();

    if(finalRange) {
      this.updateViewportStats(
        this.fromPlotlyMs(finalRange[0]),
        this.fromPlotlyMs(finalRange[1])
      );
    }
  };

  private stopPan() {
    if(!this.isPanning) {
      return;
    }
    this.isPanning = false;
    document.body.style.userSelect = '';
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
  }

  private readonly onDblClick = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if(!target?.classList?.contains('nsewdrag')) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.zoomToAll();
  };

  private readonly onWheel = (event: WheelEvent) => {
    if(!this.plotEl) {
      return;
    }

    const { minPlotlyMs, maxPlotlyMs } = this.processedData();
    if(minPlotlyMs === null || maxPlotlyMs === null) {
      return;
    }

    const fullLayout = (this.plotEl as unknown as { _fullLayout?: any })._fullLayout;
    const size = fullLayout?._size;
    if(!size) {
      return;
    }

    const rect = this.chartContainer().nativeElement.getBoundingClientRect();
    const xPx = event.clientX - rect.left;
    const yPx = event.clientY - rect.top;

    if(xPx < size.l || xPx > size.l + size.w || yPx < size.t || yPx > size.t + size.h) {
      return;
    }

    event.preventDefault();

    const current = this.activeRange ?? this.readPlotlyAxisRange();
    if(!current) {
      return;
    }

    const [curStart, curEnd] = current;
    const curSpan = curEnd - curStart;
    const maxSpan = maxPlotlyMs - minPlotlyMs;
    if(maxSpan <= 0) {
      return;
    }

    const rawMinSpan = this.timeseriesData().period.getHigherOrder()?.valueOf() ?? 1;
    const minSpan = Math.min(rawMinSpan, maxSpan);

    let deltaY = event.deltaY;
    if(event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      deltaY *= 33;
    }
    else if(event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      deltaY *= 100;
    }

    if(deltaY < 0 && curSpan <= minSpan + 1) {
      return;
    }
    if(deltaY > 0 && curSpan >= maxSpan - 1) {
      return;
    }

    const clampedDelta = Math.max(-120, Math.min(120, deltaY));
    const zoomFactor = Math.exp(clampedDelta * 0.002);
    const nextSpan = Math.min(maxSpan, Math.max(minSpan, curSpan * zoomFactor));

    const cursorFrac = Math.max(0, Math.min(1, (xPx - size.l) / size.w));
    const anchor = curStart + curSpan * cursorFrac;

    let nextStart = anchor - nextSpan * cursorFrac;
    let nextEnd = nextStart + nextSpan;

    if(nextStart < minPlotlyMs) {
      nextStart = minPlotlyMs;
      nextEnd = Math.min(maxPlotlyMs, minPlotlyMs + nextSpan);
    }
    if(nextEnd > maxPlotlyMs) {
      nextEnd = maxPlotlyMs;
      nextStart = Math.max(minPlotlyMs, maxPlotlyMs - nextSpan);
    }

    if(Math.abs(nextStart - curStart) < 1 && Math.abs(nextEnd - curEnd) < 1) {
      return;
    }

    this.activeRange = [nextStart, nextEnd];
    this.scheduleRangeRelayout(this.activeRange);
  };

  private scheduleRangeRelayout(range: [number, number]) {
    this.pendingRange = range;
    if(this.rangeRafId !== undefined || this.isRelayoutInFlight) {
      return;
    }

    this.rangeRafId = requestAnimationFrame(() => {
      this.rangeRafId = undefined;
      this.flushPendingRange();
    });
  }

  private flushPendingRange() {
    if(!this.plotEl || !this.pendingRange || this.isRelayoutInFlight) {
      return;
    }

    const container = this.chartContainer().nativeElement;
    if(!this.canRenderContainer(container)) {
      this.pendingRangeSync = true;
      this.pendingRange = undefined;
      return;
    }

    const rangeToApply = this.pendingRange;
    this.pendingRange = undefined;
    this.isRelayoutInFlight = true;

    const update: Record< string, unknown > = {
      'xaxis.autorange': false,
      'xaxis.range': this.rangeToPlotlyStrs(rangeToApply),
    };

    const nextLabelState = this.getDateLabelState(
      this.date(),
      this.showDateLine(),
      rangeToApply
    );
    if(nextLabelState !== this.lastDateLabelState) {
      const { annotations, labelState } = this.buildDateLineOverlay(
        this.date(),
        this.showDateLine(),
        rangeToApply
      );
      this.lastDateLabelState = labelState;
      update['annotations'] = annotations;
    }

    void Plotly.relayout(this.plotEl, update).finally(() => {
      this.isRelayoutInFlight = false;
      if(this.pendingRange) {
        this.scheduleRangeRelayout(this.pendingRange);
      }
    });
  }

  private handleRelayout(ev: PlotRelayoutEvent) {
    if(this.isClampingZoom) {
      return;
    }

    const { minPlotlyMs, maxPlotlyMs, statsTs } = this.processedData();
    if(statsTs.length === 0 || minPlotlyMs === null || maxPlotlyMs === null) {
      return;
    }

    if(ev['xaxis.autorange']) {
      const fullRange: [number, number] = [minPlotlyMs, maxPlotlyMs];
      this.activeRange = fullRange;
      if(this.plotEl) {
        const update: Record< string, unknown > = {
          'xaxis.autorange': false,
          'xaxis.range': this.rangeToPlotlyStrs(fullRange),
        };
        const nextLabelState = this.getDateLabelState(
          this.date(),
          this.showDateLine(),
          fullRange
        );
        if(nextLabelState !== this.lastDateLabelState) {
          const { annotations, labelState } = this.buildDateLineOverlay(
            this.date(),
            this.showDateLine(),
            fullRange
          );
          this.lastDateLabelState = labelState;
          update['annotations'] = annotations;
        }
        this.isClampingZoom = true;
        void Plotly.relayout(this.plotEl, update).finally(() => {
          this.isClampingZoom = false;
        });
      }
      this.dataZoomThrottle.run(() =>
        this.updateViewportStats(statsTs[0], statsTs[statsTs.length - 1])
      );
      return;
    }

    const rawStart =
      ev['xaxis.range[0]'] ?? (ev['xaxis.range'] as [unknown, unknown] | undefined)?.[0];
    const rawEnd =
      ev['xaxis.range[1]'] ?? (ev['xaxis.range'] as [unknown, unknown] | undefined)?.[1];

    if(rawStart === undefined || rawEnd === undefined) {
      return;
    }

    const plotlyStart = this.plotlyValToPlotlyMs(rawStart);
    const plotlyEnd = this.plotlyValToPlotlyMs(rawEnd);

    if(Number.isNaN(plotlyStart) || Number.isNaN(plotlyEnd)) {
      return;
    }

    const [clampedStart, clampedEnd] = this.clampPlotlyRange(plotlyStart, plotlyEnd);
    const clampedRange: [number, number] = [clampedStart, clampedEnd];
    if(!this.isPanning && !this.isRelayoutInFlight) {
      this.activeRange = clampedRange;
    }

    const needsClamp =
      Math.abs(clampedStart - plotlyStart) > 1 || Math.abs(clampedEnd - plotlyEnd) > 1;
    const nextLabelState = this.getDateLabelState(
      this.date(),
      this.showDateLine(),
      clampedRange
    );
    const needsLabelFlip = nextLabelState !== this.lastDateLabelState;

    if(this.plotEl && (needsClamp || needsLabelFlip)) {
      const update: Record< string, unknown > = {};
      if(needsClamp) {
        this.activeRange = clampedRange;
        update['xaxis.autorange'] = false;
        update['xaxis.range'] = this.rangeToPlotlyStrs(clampedRange);
      }
      if(needsLabelFlip) {
        const { annotations, labelState } = this.buildDateLineOverlay(
          this.date(),
          this.showDateLine(),
          clampedRange
        );
        this.lastDateLabelState = labelState;
        update['annotations'] = annotations;
      }
      this.isClampingZoom = true;
      void Plotly.relayout(this.plotEl, update).finally(() => {
        this.isClampingZoom = false;
      });
    }

    const startMs = this.fromPlotlyMs(clampedStart);
    const endMs = this.fromPlotlyMs(clampedEnd);

    this.dataZoomThrottle.run(() => this.updateViewportStats(startMs, endMs));
  }

  private clampPlotlyRange(start: number, end: number): [number, number] {
    const { minPlotlyMs, maxPlotlyMs } = this.processedData();
    if(minPlotlyMs === null || maxPlotlyMs === null) {
      return [start, end];
    }

    const maxSpan = maxPlotlyMs - minPlotlyMs;
    if(maxSpan <= 0) {
      return [minPlotlyMs, maxPlotlyMs];
    }

    let lo = Math.min(start, end);
    let hi = Math.max(start, end);

    const rawMinSpan = this.timeseriesData().period.getHigherOrder()?.valueOf() ?? 1;
    const minSpan = Math.min(rawMinSpan, maxSpan);
    const span = Math.min(maxSpan, Math.max(minSpan, hi - lo));

    const center = (lo + hi) / 2;
    lo = center - span / 2;
    hi = center + span / 2;

    if(lo < minPlotlyMs) {
      lo = minPlotlyMs;
      hi = Math.min(maxPlotlyMs, minPlotlyMs + span);
    }
    if(hi > maxPlotlyMs) {
      hi = maxPlotlyMs;
      lo = Math.max(minPlotlyMs, maxPlotlyMs - span);
    }

    return [lo, hi];
  }

  private readPlotlyAxisRange(): [number, number] | null {
    if(!this.plotEl) {
      return null;
    }
    const rawRange = (this.plotEl as unknown as { _fullLayout?: any })._fullLayout?.xaxis?.range;
    if(!Array.isArray(rawRange) || rawRange.length < 2) {
      return null;
    }

    const start = this.plotlyValToPlotlyMs(rawRange[0]);
    const end = this.plotlyValToPlotlyMs(rawRange[1]);
    if(Number.isNaN(start) || Number.isNaN(end)) {
      return null;
    }

    return [start, end];
  }

  private updateViewportStats(startMs: number, endMs: number) {
    const { statsTs, statsVals } = this.processedData();
    if(statsTs.length === 0) {
      return;
    }

    const lo = this.lowerBound(statsTs, startMs);
    const hi = this.upperBound(statsTs, endMs);

    if(lo >= hi) {
      return;
    }

    let min = Infinity;
    let max = -Infinity;
    let mean = 0;
    let m2 = 0;
    let count = 0;

    for(let i = lo; i < hi; i++) {
      const v = statsVals[i];
      if(v < min) {
        min = v;
      }
      if(v > max) {
        max = v;
      }

      count++;
      const delta = v - mean;
      mean += delta / count;
      m2 += delta * (v - mean);
    }

    if(count === 0) {
      return;
    }

    const stddev = Math.sqrt(m2 / count);
    const actualStartMs = statsTs[lo];
    const actualEndMs = statsTs[hi - 1];

    this.lastSyncedStartMs = actualStartMs;
    this.lastSyncedEndMs = actualEndMs;

    this.startDate.set(DateTime.fromMillis(actualStartMs, { zone: HST_ZONE }));
    this.endDate.set(DateTime.fromMillis(actualEndMs, { zone: HST_ZONE }));

    this.viewportStats.emit({ min, max, mean, stddev });
  }

  private getDateLabelState(
    targetDate: DateTime | null | undefined,
    isVisible: boolean,
    range?: [number, number]
  ): DateLabelState {
    if(!isVisible || !targetDate) {
      return 'hidden';
    }

    const xVal = this.toPlotlyMs(targetDate);
    if(!range) {
      return 'right';
    }

    const [rangeStart, rangeEnd] = range;
    if(xVal < rangeStart || xVal > rangeEnd) {
      return 'hidden';
    }

    const span = rangeEnd - rangeStart;
    const frac = span > 0 ? (xVal - rangeStart) / span : 0;
    return frac > 0.85 ? 'left' : 'right';
  }

  private buildDateLineOverlay(
    targetDate: DateTime | null | undefined,
    isVisible: boolean,
    range?: [number, number]
  ): {
    shapes: PartialShape[];
    annotations: PartialAnnotation[];
    labelState: DateLabelState;
  } {
    if(!isVisible || !targetDate) {
      return { shapes: [], annotations: [], labelState: 'hidden' };
    }

    const xVal = this.toPlotlyMs(targetDate);
    const xStr = this.plotlyMsToStr(xVal);
    const labelState = this.getDateLabelState(targetDate, isVisible, range);

    const shapes: PartialShape[] = [
      {
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: xStr,
        x1: xStr,
        y0: 0,
        y1: 1,
        line: {
          color: '#ff1744',
          width: 3,
          dash: COMPACT_DATE_DASH,
        },
      },
    ];

    if(labelState === 'hidden') {
      return { shapes, annotations: [], labelState };
    }

    const placeLeft = labelState === 'left';

    const annotation: RotatedAnnotation = {
      xref: 'x',
      yref: 'paper',
      x: xStr,
      y: 0.97,
      text: 'Selected Date',
      textangle: -90,
      showarrow: false,
      xanchor: placeLeft ? 'right' : 'left',
      yanchor: 'top',
      xshift: placeLeft ? -8 : 8,
      bgcolor: 'rgba(255, 255, 255, 0.92)',
      bordercolor: 'rgba(0, 0, 0, 0.25)',
      borderwidth: 1,
      borderpad: 4,
      font: {
        family: CHART_FONT_FAMILY,
        color: '#000000',
        size: 13,
      },
    };

    return {
      shapes,
      annotations: [annotation as PartialAnnotation],
      labelState,
    };
  }

  private toPlotlyMs(dt: DateTime): number {
    return dt.toMillis() + HST_OFFSET_MS;
  }

  private fromPlotlyMs(plotlyMs: number): number {
    return plotlyMs - HST_OFFSET_MS;
  }

  private plotlyMsToStr(plotlyMs: number): string {
    return new Date(plotlyMs).toISOString().slice(0, 23).replace('T', ' ');
  }

  private rangeToPlotlyStrs(range: [number, number]): [string, string] {
    return [this.plotlyMsToStr(range[0]), this.plotlyMsToStr(range[1])];
  }

  private plotlyValToPlotlyMs(val: unknown): number {
    if(typeof val === 'number') {
      return val;
    }
    if(typeof val === 'string') {
      const parsed = DateTime.fromSQL(val, { zone: 'utc' });
      if(parsed.isValid) {
        return parsed.toMillis();
      }
      return DateTime.fromISO(val, { zone: 'utc' }).toMillis();
    }
    return NaN;
  }

  private lowerBound(arr: Float64Array, target: number): number {
    let low = 0;
    let high = arr.length;
    while(low < high) {
      const mid = (low + high) >>> 1;
      if(arr[mid] < target) {
        low = mid + 1;
      }
      else {
        high = mid;
      }
    }
    return low;
  }

  private upperBound(arr: Float64Array, target: number): number {
    let low = 0;
    let high = arr.length;
    while(low < high) {
      const mid = (low + high) >>> 1;
      if(arr[mid] <= target) {
        low = mid + 1;
      }
      else {
        high = mid;
      }
    }
    return low;
  }

  private resolveThemeColor(cssVar: string, fallback: string, opacity: number = 1): string {
    const div = document.createElement('div');
    div.style.visibility = 'hidden';
    div.style.color = `var(${cssVar}, ${fallback})`;
    document.body.appendChild(div);

    const computedColor = getComputedStyle(div).color;
    document.body.removeChild(div);

    const rgbValues = computedColor.match(/\d+(\.\d+)?/g);
    if(rgbValues && rgbValues.length >= 3) {
      return `rgba(${rgbValues[0]}, ${rgbValues[1]}, ${rgbValues[2]}, ${opacity})`;
    }

    return fallback;
  }
}