import { inject, Injector, resource, ResourceRef, runInInjectionContext, signal, Signal, WritableSignal } from "@angular/core";
import { Tab } from "../layout/tabs";
import { HCDPTimeseriesData } from "./timeseries";
import { Locations } from "../../components/tabs/locations/locations";
import { DatasetOptions } from "../../components/tabs/dataset-options/dataset-options";
import { Charts } from "../../components/tabs/charts/charts";
import { ApiHandler } from "../../services/requests/api-handler";
import { DateTime } from "luxon";
import { firstValueFrom, map } from "rxjs";
import { Period } from "./time";
import { DataWarnings, DetailBlock, HCDPDatasetDefinition, HCDPLayout, HCDPVisSchema, OptionControlData, StaticSchemaData, TimeseriesData, TimeseriesSchemaData, VisualizationData } from "./recipe";
import { DataStreamManager } from "./dataStreams";
import { DataStateController } from "./stateController";
import { MapState } from "./mapState";
import { ExportStaticDataHandler, ExportTimeseriesDataHandler } from "./export";
import { LocationManager } from "./locationManager";
import { TabManager } from "./tabManager";
import { Configuration } from "../../services/configuration/configuration";
import { Details } from "../../components/tabs/details/details";
import { RangeHandler, UnitHandler } from "./units";


export class HCDPDataset {
  private injector = inject(Injector);
  private requestManager = inject(ApiHandler);
  private config = inject(Configuration);

  private _data: Promise<HCDPVisSubtypes>;
  private _active: WritableSignal<boolean> = signal(false);

  constructor(definition: HCDPDatasetDefinition) {
    const { id, label, datatypeLabel, description, layout } = definition;
    this._data = this.initializeData(id, label, datatypeLabel, description, layout);
  }

  private async initializeData(id: string, label: string, datatypeLabel: string, description: string, visLayout: HCDPLayout): Promise<HCDPVisSubtypes> {
    let { schema, warnings, data } = visLayout;
    switch(schema) {
      case "timeseries": {
        let castData = data as TimeseriesSchemaData;
        let { visualization, timeseries } = castData;
        let range = await this.getDatasetRange(timeseries, visualization.datasetParams);
        return runInInjectionContext(this.injector, () => {
          return new HCDPDatasetTimeseriesVisualization(id, label, datatypeLabel, description, castData, warnings, { range }, this._active.asReadonly());
        });
      }
      case "static": {
        return runInInjectionContext(this.injector, () => {
          let castData = data as StaticSchemaData;
          return new HCDPDatasetStaticVisualization(id, label, datatypeLabel, description, castData, warnings, this._active.asReadonly());
        });
      }
    }
  }

  private async getDatasetRange(timeseries: TimeseriesData, datasetParams: Record<string, string>) {
    let rangeOverride = timeseries.range;
    let dateRange: [DateTime, DateTime];
    // if range override provided on both ends resolve directly with these values
    if(rangeOverride && rangeOverride[0] && rangeOverride[1]) {
      dateRange = (rangeOverride as [string, string]).map((isoDate: string) => {
        return DateTime.fromISO(isoDate, { zone: this.config.timezone });
      }) as [DateTime, DateTime];
    }
    // otherwise get range from API
    else {
      dateRange = await firstValueFrom(
        this.requestManager.get<[string, string]>("/datasets/date/range", { params: datasetParams })
        .pipe(
          map(
            (dates: [string, string]) => {
              if(rangeOverride && rangeOverride[0]) {
                dates[0] = rangeOverride[0];
              }
              if(rangeOverride && rangeOverride[1]) {
                dates[1] = rangeOverride[1];
              }
              return dates.map((isoDate: string) => {
                return DateTime.fromISO(isoDate, { zone: this.config.timezone });
              }) as [DateTime, DateTime];
            }
          )
        )
      );
    }
    return dateRange;
  }

  get data() {
    return this._data;
  }

  public activate() {
    this._active.set(true);
  }

  public deactivate() {
    this._active.set(false);
  }
}


export abstract class HCDPDatasetVisualization {
  public abstract readonly type: HCDPVisSchema;

  private _id: string;
  private _label: string;
  private _datatypeLabel: string;
  private _description: string;
  private _tabManager: TabManager;
  private _active: Signal<boolean>;
  private _datasetParams: Record<string, string>;
  private _warnings: DataWarnings | undefined;
  private _unitHandler: UnitHandler;
  private _rangeHandler: RangeHandler;
  private _dataState: DataStateController;
  private _dataStreamManager: DataStreamManager;
  private _mapState: MapState;
  private _locationManager: LocationManager;
  private _detailBlocks: { label: string, source: ResourceRef<string> }[];

  constructor(
    id: string,
    label: string,
    datatypeLabel: string,
    description: string,
    tabs: Tab[],
    visualization: VisualizationData,
    warnings: DataWarnings | undefined,
    active: Signal<boolean>
  ) {
    this._id = id;
    this._label = label;
    this._datatypeLabel = datatypeLabel;
    this._description = description;
    this._tabManager = new TabManager(tabs);
    this._active = active;
    this._warnings = warnings;

    let { datasetParams, sources, detailBlocks, units, options, mapLayers } = visualization;
    this._datasetParams = datasetParams;

    this._unitHandler = new UnitHandler(units);
    this._rangeHandler = new RangeHandler(units, this._unitHandler);
    this._dataState = new DataStateController(active, options, this._unitHandler);
    this._dataStreamManager = new DataStreamManager(datasetParams, sources, this._dataState, this._unitHandler);
    this._mapState = new MapState(mapLayers, this._rangeHandler, this._unitHandler);
    this._locationManager = new LocationManager();
    this._detailBlocks = this.createDetailBlocks(detailBlocks ?? []);
  }

  private createDetailBlocks(detailBlocks: DetailBlock[]) {
    return detailBlocks.map((detailBlock: DetailBlock) => {
      let source: ResourceRef<string>;
      switch(detailBlock.sourceType) {
        case "static": {
          source = resource({
            params: () => undefined,
            loader: async () => "",
            defaultValue: detailBlock.source
          });
          break;
        }
        case "stream": {
          source = this._dataStreamManager.getStream(detailBlock.source);
          break;
        }
      }
      return {
        label: detailBlock.label,
        source
      };
    });
  }

  getParameterizedString(streams?: string[], exclude: string[] = []) {
    let parameterizedString = this.id;
    let excludeSet = new Set<string>([...exclude, ...Object.keys(this._datasetParams), "returnEmptyNotFound", "type"]);
    if(streams) {
      let consumed: Set<string> = new Set<string>();
      for(let stream of streams) {
        let streamParams = this._dataStreamManager.getStreamParams(stream)() ?? {};
        for(let field in streamParams) {
          // skip consumed fields
          if(!excludeSet.has(field) && !consumed.has(field)) {
            parameterizedString += `_${streamParams[field]}`;
            consumed.add(field);
          }
        }
      }
    }
    else {
      for(let field of this._dataStreamManager.universalParams) {
        if(!excludeSet.has(field)) {
          let value = this._dataState.getControl(field)?.stringValue;
          if(value) {
            parameterizedString += `_${value}`;
          }
        }
      }
    }
    return parameterizedString;
  }

  valueLabel(): string {
    let label = this.datatypeLabel;
    let unit = this._unitHandler.unit().shortName;
    if(unit) {
      label += ` (${unit})`;
    }
    return label;
  }

  abstract get exportData(): ExportTimeseriesDataHandler | ExportStaticDataHandler;

  get tabManager() {
    return this._tabManager;
  }

  protected get active() {
    return this._active;
  }

  get id() {
    return this._id;
  }

  get label() {
    return this._label;
  }

  get datatypeLabel() {
    return this._datatypeLabel;
  }

  get description() {
    return this._description;
  }

  get warnings() {
    return { ...(this._warnings ?? {}) };
  }

  get detailBlocks() {
    return [...this._detailBlocks];
  }

  get dataStreams() {
    return this._dataStreamManager;
  }

  get dataState() {
    return this._dataState;
  }

  get mapState() {
    return this._mapState;
  }

  get locationManager() {
    return this._locationManager;
  }

  get unitHandler() {
    return this._unitHandler;
  }

  get rangeHandler() {
    return this._rangeHandler;
  }
}


export class HCDPDatasetTimeseriesVisualization extends HCDPDatasetVisualization {
  public override readonly type = "timeseries" as const;
  private static readonly DATE_CHUNK_SIZE = 2500;

  private _timeseriesData: HCDPTimeseriesData;
  private _exportData: ExportTimeseriesDataHandler;
  private _dateChunks: [DateTime, DateTime][];

  constructor(
    id: string,
    label: string,
    datatypeLabel: string,
    description: string,
    layout: TimeseriesSchemaData,
    warnings: DataWarnings | undefined,
    initData: { range: [DateTime, DateTime] },
    active: Signal<boolean>
  ) {
    let tabs: Tab[] = [
      new Tab("details", "Details", Details),
      new Tab("options", "Options", DatasetOptions),
      new Tab("locations", "Locations", Locations),
      new Tab("charts", "Charts", Charts)
    ];

    let { visualization, timeseries, export: exportData } = layout;
    let [startDate, endDate] = initData.range;

    let config = inject(Configuration);
    let defaultDate: DateTime;
    if(timeseries.defaultDate) {
      defaultDate = DateTime.fromISO(timeseries.defaultDate, { zone: config.timezone });
    }
    else {
      defaultDate = endDate;
    }

    let periodData = new Period(timeseries.period.unit, timeseries.period.interval);
    let timeseriesData = new HCDPTimeseriesData(periodData, startDate, endDate);

    let dateControl: OptionControlData<"date"> = {
      id: "date",
      label: "Date",
      description: "The date represented by the data.",
      type: "date",
      values: timeseriesData
    };

    let timeseriesVisualization: VisualizationData = {
      ...visualization,
      options: {
        defaults: {
          ...visualization.options.defaults,
          date: timeseriesData.formatDate(defaultDate)
        },
        controls: [dateControl, ...visualization.options.controls]
      }
    };

    super(id, label, datatypeLabel, description, tabs, timeseriesVisualization, warnings, active);

    this._timeseriesData = timeseriesData;
    this._exportData = new ExportTimeseriesDataHandler(exportData, visualization.datasetParams, this._timeseriesData);
    this._dateChunks = this.createDateChunks();
  }

  private createDateChunks(): [DateTime, DateTime][] {
    let chunks: [DateTime, DateTime][] = [];
    let date = this._timeseriesData.start;
    while(date <= this._timeseriesData.end) {
      let chunkEnd = this._timeseriesData.period.add(HCDPDatasetTimeseriesVisualization.DATE_CHUNK_SIZE, date);
      if(chunkEnd > this._timeseriesData.end) {
        chunkEnd = this._timeseriesData.end;
      }
      chunks.push([date, chunkEnd]);
      date = this._timeseriesData.period.add(1, chunkEnd);
    }
    return chunks;
  }

  override valueLabel(includePeriod: boolean = false): string {
    let label = super.valueLabel();
    if(includePeriod) {
      let period = this._timeseriesData.period.getLabel("data");
      period = `${period.charAt(0).toUpperCase()}${period.slice(1)}`;
      return `${period} ${label}`;
    }
    return label;
  }

  override get exportData() {
    return this._exportData;
  }

  get timeseriesData() {
    return this._timeseriesData;
  }

  get dateChunks() {
    return this._dateChunks;
  }
}


export class HCDPDatasetStaticVisualization extends HCDPDatasetVisualization {
  public override readonly type = "static" as const;

  private _exportData: ExportStaticDataHandler;

  constructor(
    id: string,
    label: string,
    datatypeLabel: string,
    description: string,
    layout: StaticSchemaData,
    warnings: DataWarnings | undefined,
    active: Signal<boolean>
  ) {
    let tabs: Tab[] = [
      new Tab("details", "Details", Details),
      new Tab("options", "Options", DatasetOptions),
      new Tab("locations", "Locations", Locations),
      new Tab("charts", "Charts", Charts)
    ];

    let { visualization, export: exportData } = layout;
    super(id, label, datatypeLabel, description, tabs, visualization, warnings, active);

    this._exportData = new ExportStaticDataHandler(exportData, visualization.datasetParams);
  }

  override get exportData() {
    return this._exportData;
  }
}


export type HCDPVisSubtypes = HCDPDatasetTimeseriesVisualization | HCDPDatasetStaticVisualization;