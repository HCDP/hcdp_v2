import { Component, computed, effect, inject, resource, signal, untracked, ChangeDetectionStrategy, input } from "@angular/core";
import { TimeseriesChart } from "../controls/timeseries-chart/timeseries-chart";
import { HCDPDatasetTimeseriesVisualization } from "../../models/datasets/dataset";
import { DateTime } from "luxon";
import { Params } from "@angular/router";
import { ApiHandler } from "../../services/requests/api-handler";
import { firstValueFrom, map } from "rxjs";
import { DataStreamType } from "../../models/datasets/recipe";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { RasterData } from "../../models/leaflet/rasterData";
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
  apiHandler = inject(ApiHandler);

  dataset = input.required<HCDPDatasetTimeseriesVisualization>();

  private cachedRawData: Map<DateTime, number> | null = null;
  private lastTimeseriesInfo: TimeseriesInfo | null = null;

  displayedColumns: string[] = ["metric", "value"];

  dataStream = signal<Map<DateTime, number> | null>(null);
  timeseriesInfo = signal<TimeseriesInfo | null>(null);
  graphStats = signal<{
    metric: string;
    value: number;
  }[]>([]);

  unitHandler = computed(() => {
    return this.dataset().unitHandler;
  });

  units = computed(() => {
    return this.unitHandler().unit();
  });

  date = computed(() => {
    let controller = this.dataset().dataState.getControl("date")! as OptionState<"date">;
    let date = controller.value();
    return date;
  });

  label = computed(() => {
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

  subtext = computed(() => {
    let dataset = this.dataset();
    let label = dataset.valueLabel();
    return label;
  });

  mapStatLabel = computed(() => {
    let dataset = this.dataset();
    let controller = dataset.dataState.getControl("date");
    let label = "Map Statistics";
    if(controller) {
      label = `${controller.stringValue} ${label}`;
    }
    return label;
  });

  tabManager = computed(() => {
    return this.dataset().tabManager;
  });

  timeseriesData = computed(() => {
    return this.dataset().timeseriesData;
  });

  rasterData = computed(() => {
    let rasterStreams = this.dataset().dataStreams.getStreamsOfType("raster");
    // assume one for now
    for(let streamId in rasterStreams) {
      if(rasterStreams[streamId].hasValue()) {
        let rasterData: RasterData = rasterStreams[streamId].value();
        return rasterData;
      }
    }
    return undefined;
  });

  tsExportName = computed(() => {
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

  hasSelection = computed(() => {
    return this.timeseriesInfo() !== null;
  });

  isLoading = computed(() => {
    return this.timeseriesDataResource.isLoading();
  });

  hasError = computed(() => {
    return this.timeseriesDataResource.error() !== undefined;
  });

  hasData = computed(() => {
    const stream = this.dataStream();
    return stream !== null && stream.size > 0;
  });

  hasNoData = computed(() => {
    return this.hasSelection() && !this.isLoading() && !this.hasError() && !this.hasData();
  });

  getStatisticsBlock(stats: Statistics) {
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

  timeseriesDataResource = resource({
    // Trigger the loader whenever the query info OR the selected unit changes
    params: () => ({
      info: this.timeseriesInfo(),
      unitHandler: this.unitHandler(),
      unit: this.units()
    }),

    loader: async ({ params: { info, unitHandler }, abortSignal }) => {
      if(!info) {
        this.dataStream.set(null);
        this.graphStats.set([]);
        this.cachedRawData = null;
        this.lastTimeseriesInfo = null;
        return null;
      }

      // only units changed, reuse raw data and batch convert
      if(this.lastTimeseriesInfo && this.lastTimeseriesInfo.equal(info) && this.cachedRawData) {
        const convertedMap = this.convertTimeseriesMap(this.cachedRawData, unitHandler);
        this.dataStream.set(convertedMap);
        return true;
      }

      // query params changed, fetch new data from network
      this.dataStream.set(null);
      this.graphStats.set([]);
      const rawCache = new Map<DateTime, number>();
      this.cachedRawData = rawCache;
      this.lastTimeseriesInfo = null;

      const dateChunks = this.dataset().dateChunks;

      const chunkRequests = dateChunks.map(async (dateRange: [DateTime, DateTime]) => {
        let data = await (info.type == "raster"
          ? this.createRasterTSQuery(info, dateRange, abortSignal)
          : this.createStationTSQuery(info, dateRange, abortSignal));

        if(abortSignal.aborted) {
          return;
        }

        data.forEach((val, key) => {
          rawCache.set(key, val);
        });

        const convertedChunk = this.convertTimeseriesMap(data, unitHandler);

        this.dataStream.update(current => {
          const updatedMap = current ? new Map(current) : new Map<DateTime, number>();
          convertedChunk.forEach((val, key) => {
            updatedMap.set(key, val);
          });
          return updatedMap;
        });
      });

      try {
        await Promise.all(chunkRequests);
        if(!abortSignal.aborted) {
          this.lastTimeseriesInfo = info;
        }
      }
      catch(e: any) {
        if(e.name !== "AbortError") {
          this.cachedRawData = null;
          this.lastTimeseriesInfo = null;
          throw e;
        }
      }

      return true;
    }
  });

  setViewportstats(viewportStats: Statistics) {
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
    // Sync tab loading animation with resource loading state
    effect((onCleanup) => {
      const loading = this.isLoading();
      const manager = this.tabManager();

      untracked(() => {
        manager.setAnimation("charts", loading ? TabManager.ANIMATIONS.GRAPH_LOADING : null);
      });

      onCleanup(() => {
        untracked(() => {
          manager.setAnimation("charts", null);
        });
      });
    });

    effect(() => {
      let location = this.dataset().locationManager.location();

      if(!location) {
        this.timeseriesInfo.set(null);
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
        this.timeseriesInfo.set(null);
        return;
      }
      // assume one for now
      let streamId = streamIds[0];
      // get the stream params
      let params = this.dataset().dataStreams.getStreamParams(streamId)();
      if(!params) {
        this.timeseriesInfo.set(null);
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