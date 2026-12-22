import { Component, computed, effect, inject, resource, signal, untracked, ChangeDetectionStrategy, input, DestroyRef } from "@angular/core";
import { TimeseriesChart } from "../controls/timeseries-chart/timeseries-chart";
import { HCDPDatasetTimeseriesVisualization } from "../../models/datasets/dataset";
import { DateTime } from "luxon";
import { Params } from "@angular/router";
import { ApiHandler } from "../../services/requests/api-handler";
import { firstValueFrom, map } from "rxjs";
import { DataStreamType } from "../../models/datasets/recipe";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { DecimalPipe } from "@angular/common";
import { MatTableModule } from "@angular/material/table";
import { MatCardModule } from "@angular/material/card";
import { TabManager } from "../../models/datasets/tabManager";
import { MatIconModule } from "@angular/material/icon";
import { OptionState } from "../../models/datasets/stateController";
import { Statistics } from "../../models/general/stats";
import { UnitHandler } from "../../models/datasets/units";

@Component({
  selector: "app-timeseries",
  imports: [ TimeseriesChart, MatProgressSpinnerModule, DecimalPipe, MatTableModule, MatCardModule, MatIconModule ],
  templateUrl: "./timeseries.html",
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: "./timeseries.scss"
})
export class Timeseries {
  private apiHandler = inject(ApiHandler);

  dataset = input.required<HCDPDatasetTimeseriesVisualization>();


  private destroyRef = inject(DestroyRef);

  private timeseriesInfo = signal<TimeseriesInfo | null>(null);
  protected graphStats = signal<{
    metric: string;
    value: number;
  }[]>([]);

  private rawData = signal<Map<DateTime, number> | null>(null);
  protected dataStream = computed(() => {
    const raw = this.rawData();
    if (!raw) {
      return null;
    }
    this.units();
    return this.convertTimeseriesMap(raw, this.unitHandler());
  });

  private unitHandler = computed(() => {
    return this.dataset().unitHandler;
  });

  private units = computed(() => {
    return this.unitHandler().unit();
  });

  protected date = computed(() => {
    let controller = this.dataset().dataState.getControl("date")! as OptionState<"date">;
    let date = controller.value();
    return date;
  });

  protected label = computed(() => {
    const dataset = this.dataset();
    const location = dataset.locationManager.location();

    if(!location) {
      return dataset.label;
    }

    if(location.type === "map") {
      const { lat, lng } = location.location;
      return `Lat: ${lat.toFixed(4)}, Lng: ${lng.toFixed(4)}`;
    }

    const { name, skn } = location.location;
    return name ? `${name} (SKN: ${skn})` : `Station (SKN: ${skn})`;
  });

  protected subtext = computed(() => {
    let dataset = this.dataset();
    let label = dataset.valueLabel();
    return label;
  });

  private tabManager = computed(() => {
    return this.dataset().tabManager;
  });

  protected timeseriesData = computed(() => {
    return this.dataset().timeseriesData;
  });

  protected tsExportName = computed(() => {
    let dataset = this.dataset();
    let location = dataset.locationManager.location();

    if(!location) return "";

    let label: string;
    if(location.type == "map") {
      let streamIds = dataset.dataStreams.getStreamIdsOfType("raster");
      let parameterizedString = dataset.getParameterizedString(streamIds, ["date"]);
      let { lat, lng } = location.location;
      label = `${lat.toFixed(4)}_${lng.toFixed(4)}_${parameterizedString}`;
    }
    else {
      let streamIds = dataset.dataStreams.getStreamIdsOfType("stations");
      let parameterizedString = dataset.getParameterizedString(streamIds, ["date"]);
      let { name, skn } = location.location;
      label = `${name?.toLowerCase().split(" ").join("_")}_skn${skn}_${parameterizedString}`;
    }

    return label;
  });

  protected hasSelection = computed(() => {
    return this.timeseriesInfo() !== null;
  });

  protected isLoading = computed(() => {
    return this.timeseriesDataResource.isLoading();
  });
  private animationTimer: number | undefined;

  protected hasError = computed(() => {
    return this.timeseriesDataResource.error() !== undefined;
  });

  protected hasData = computed(() => {
    const stream = this.dataStream();
    return stream !== null && stream.size > 0;
  });

  protected hasNoData = computed(() => {
    return this.hasSelection() && !this.isLoading() && !this.hasError() && !this.hasData();
  });

  private getStatisticsBlock(stats: Statistics) {
    return [
      { metric: "Minimum", value: stats.min },
      { metric: "Maximum", value: stats.max },
      { metric: "Mean", value: stats.mean },
      { metric: "Standard Deviation", value: stats.stddev }
    ];
  }

  private convertTimeseriesMap(rawMap: Map<DateTime, number>, unitHandler: UnitHandler): Map<DateTime, number> {
    const convertedMap = new Map<DateTime, number>();
    if(rawMap.size === 0) {
      return convertedMap;
    }

    const keys = [...rawMap.keys()];
    const rawValues = [...rawMap.values()];
    const displayValues = unitHandler.shouldConvert()
      ? unitHandler.convertToDisplay(rawValues)
      : rawValues;

    for(let i = 0; i < keys.length; i++) {
      convertedMap.set(keys[i], Number(displayValues[i].toFixed(2)));
    }
    return convertedMap;
  }

  private timeseriesDataResource = resource({
    params: () => this.timeseriesInfo() ?? undefined,
    loader: async ({ params: info, abortSignal }) => {
      this.rawData.set(null);
      this.graphStats.set([]);

      const dateChunks = this.dataset().dateChunks;

      const chunkRequests = dateChunks.map(async (dateRange: [DateTime, DateTime]) => {
        const data = await (info.type == "raster" ? this.createRasterTSQuery(info, dateRange, abortSignal) : this.createStationTSQuery(info, dateRange, abortSignal));

        if(abortSignal.aborted) {
          return;
        }

        this.rawData.update(current => {
          const updatedMap = current ? new Map(current) : new Map<DateTime, number>();
          data.forEach((val, key) => {
            updatedMap.set(key, val);
          });
          return updatedMap;
        });
      });

      try {
        await Promise.all(chunkRequests);
      }
      catch(e: any) {
        if(e.name !== "AbortError") {
          throw e;
        }
      }
      return true;
    }
  });

  protected setViewportstats(viewportStats: Statistics) {
    let statBlock = this.getStatisticsBlock(viewportStats);
    this.graphStats.set(statBlock);
  }

  private async createStationTSQuery(info: TimeseriesInfo, dateRange: [DateTime, DateTime], abortSignal: AbortSignal): Promise<Map<DateTime, number>> {
    let ep = "/stations/value";

    let [ start, end ] = dateRange;
    const queryParams = {
      ...info.params,
      startDate: this.timeseriesData().formatDate(start),
      endDate: this.timeseriesData().formatDate(end)
    };

    const data = await firstValueFrom(
      this.apiHandler.get<any>(ep, {
        params: queryParams,
        abortSignal: abortSignal
      }).pipe(map((values: any) => {
        let tsMap = new Map<DateTime, number>();
        for(let item of values) {
          let { value: valueData } = item;
          let { value, date } = valueData;

          tsMap.set(this.timeseriesData().parseDate(date), value);
        }
        return tsMap;
      }))
    );
    return data;
  }

  private async createRasterTSQuery(info: TimeseriesInfo, dateRange: [DateTime, DateTime], abortSignal: AbortSignal): Promise<Map<DateTime, number>> {
    let ep = "/raster/timeseries";

    let [ start, end ] = dateRange;
    const queryParams = {
      ...info.params,
      start: start.toISO(),
      end: end.toISO()
    };

    const data = await firstValueFrom(
      this.apiHandler.get<any>(ep, {
        params: queryParams,
        abortSignal: abortSignal
      }).pipe(map((values: Record<string, number>) => {
        let tsMap = new Map<DateTime, number>();
        for(let date in values) {
          tsMap.set(this.timeseriesData().parseDate(date), values[date]);
        }
        return tsMap;
      }))
    );
    return data;
  }

  constructor() {
    const MIN_ANIMATION_DURATION_MS = 10000;
    // Sync tab loading animation with resource loading state
    effect(() => {
      const loading = this.isLoading();
      const manager = this.tabManager();
      untracked(() => {
        if(loading) {
          manager.setAnimation("charts", TabManager.ANIMATIONS.GRAPH_LOADING);
          if(this.animationTimer !== undefined) {
            clearTimeout(this.animationTimer);
          }
          this.animationTimer = setTimeout(() => {
            this.animationTimer = undefined;
            if(!this.isLoading()) {
              manager.setAnimation("charts", null);
            }
          }, MIN_ANIMATION_DURATION_MS);
        }
        else if(this.animationTimer === undefined) {
          manager.setAnimation("charts", null);
        }
      });
    });

    effect(() => {
      let location = this.dataset().locationManager.location();

      if(!location) {
        this.clearTimeseries();
        return;
      }

      let label: string;
      if(location.type == "map") {
        let { lat, lng } = location.location;
        label = `${lat.toFixed(4)}, ${lng.toFixed(4)} Timeseries Data`;
      }
      else {
        let { name, skn } = location.location;
        label = `${name} (SKN: ${skn}) Timeseries Data`;
      }

      let streamIds: string[] = [];
      let streamType: DataStreamType;
      let baseParams: Params = {};
      if(location.type == "map") {
        streamType = "raster";
        baseParams = {
          ...location.location
        };
      }
      else {
        streamType = "stations";
        baseParams.station_id = location.location.skn;
      }
      streamIds = this.dataset().dataStreams.getStreamIdsOfType(streamType);
      // if no streams for the selected type reset and ignore
      if(streamIds.length < 1) {
        this.clearTimeseries();
        return;
      }
      // assume one for now
      let streamId = streamIds[0];
      // get the stream params
      let params = this.dataset().dataStreams.getStreamParams(streamId)();
      if(!params) {
        this.clearTimeseries();
        return;
      }
      let mergedParams = {
        ...baseParams,
        ...params
      };
      if(mergedParams.date) {
        delete mergedParams.date;
      }

      let timeseriesInfo = new TimeseriesInfo(streamType, mergedParams, label);
      untracked(() => {
        let currentTimeseriesInfo = this.timeseriesInfo();
        if(currentTimeseriesInfo === null || !timeseriesInfo.equal(currentTimeseriesInfo)) {
          this.timeseriesInfo.set(timeseriesInfo);
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      clearTimeout(this.animationTimer);
      this.tabManager().setAnimation("charts", null);
    });
  }

  private clearTimeseries() {
    this.timeseriesInfo.set(null);
    this.rawData.set(null);
    this.graphStats.set([]);
  }
}

class TimeseriesInfo {
  private _type: DataStreamType;
  private _params: Params;
  private _label: string;

  constructor(type: DataStreamType, params: Params, label: string) {
    this._type = type;
    this._params = params;
    this._label = label;
  }

  get type() {
    return this._type;
  }

  get params() {
    return this._params;
  }

  get label() {
    return this._label;
  }

  public equal(compare: TimeseriesInfo): boolean {
    if(this._type !== compare.type) {
      return false;
    }

    const thisKeys = Object.keys(this._params);
    const compareKeys = Object.keys(compare.params);

    if(thisKeys.length !== compareKeys.length) {
      return false;
    }

    for(const key of thisKeys) {
      if(this._params[key as keyof typeof this._params] !== compare.params[key as keyof typeof compare.params]) {
        return false;
      }
    }

    return true;
  }
}