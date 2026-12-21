import { computed, Signal, signal, WritableSignal } from "@angular/core"
import * as L from "leaflet"

export interface RawStationData<T = RawStationMetadata | StationValue> {
  name: string,
  value: T,
  _etag: {
    $oid: string
  },
  _id: {
    $oid: string
  }
}

export type RawStationMetadata = StationMetadata & { id_field: string, station_group: string };

export interface StationMetadata {
  skn: string,
  lat: number,
  lng: number,
  elevation_m?: number
  name?: string,
  observer?: string,
  network?: string,
  island?: string,
  ncei_id?: string,
  nws_id?: string,
  nesdis_id?: string,
  scan_id?: string,
  smart_node_rf_id?: string
}

// ignore other datatype properties, unimportant here
export interface StationValue {
  value: number,
  station_id: string,
}


export class StationData {
  private _metadata: StationMetadata;
  private _value: number;

  constructor(metadata: StationMetadata, value: number) {
    this._metadata = metadata;
    this._value = value;
  }

  get fields(): StationDataField[] {
    return [...Object.keys(this._metadata), "value"] as StationDataField[];
  }

  get metadata() {
    return { ...this._metadata };
  }

  get value() {
    return this._value;
  }

  getField(field: StationDataField) {
    if(field === "value") {
      return this._value;
    }
    else {
      return this._metadata[field];
    }
  }
}

export class HCDPStationDataManager {
  private dataMap: Record<string, StationData>;
  private _stationFilters: WritableSignal<StationFilter[]>;
  private _viewportFilter: WritableSignal<StationViewportFilter | null>;
  private _filteredStationsSignal: Signal<StationData[]>;

  constructor(metadata: Record<string, StationMetadata>, values: StationValue[]) {
    this.dataMap = {};
    // combine
    for(let value of values) {
      let skn = value.station_id;
      let valueMetadata = metadata[skn];
      let stationData: StationData = new StationData(valueMetadata, value.value);
      this.dataMap[skn] = stationData;
    }
    this._stationFilters = signal([]);
    this._viewportFilter = signal(null);
    this._filteredStationsSignal = computed(() => this.computeFilteredStations());
  }

  get stationData() {
    return this.dataMap;
  }

  getStationData(id: string) {
    return this.dataMap[id];
  }

  get filteredStations() {
    return this._filteredStationsSignal;
  }

  get stationFilters() {
    return this._stationFilters();
  }

  get viewportFilter() {
    return this._viewportFilter();
  }


  addFilter(field: StationDataField, type: "value" | "range", values: string[] | [number, number], negate: boolean = false) {
    let filter = new StationFilter(field, type, values, negate);
    this._stationFilters.update(filters => [...filters, filter]);
    return filter;
  }

  removeFilter(filter: StationFilter) {
    let current = this._stationFilters();
    let index = current.indexOf(filter);
    if(index >= 0) {
      let next = [...current];
      next.splice(index, 1);
      this._stationFilters.set(next);
      return true;
    }
    return false;
  }

  setViewportFilter(bounds: Signal<L.LatLngBounds | null>) {
    let filter = new StationViewportFilter(bounds);
    this._viewportFilter.set(filter);
    return filter;
  }

  removeViewportFilter() {
    let hadFilter = this._viewportFilter() !== null;
    this._viewportFilter.set(null);
    return hadFilter;
  }

  private computeFilteredStations(): StationData[] {
    let filters = this._stationFilters();
    let viewportFilter = this._viewportFilter();
    if(viewportFilter) {
      viewportFilter.bounds;
    }

    let filteredStations: StationData[] = [];
    for(let id in this.dataMap) {
      let stationData = this.dataMap[id];
      let pass = true;
      if(viewportFilter && !viewportFilter.match(stationData)) {
        pass = false;
      }
      if(pass) {
        for(let filter of filters) {
          if(!filter.match(stationData)) {
            pass = false;
            break;
          }
        }
      }
      if(pass) {
        filteredStations.push(stationData);
      }
    }
    return filteredStations;
  }
}


export type StationMetadataField = keyof StationMetadata;
export type StationDataField = StationMetadataField | "value";

export class StationFilter {
  private _field: StationDataField;
  private _type: "value" | "range";
  private _values: string[] | [number, number];
  private _negate: boolean;

  constructor(field: StationDataField, type: "value" | "range", values: string[] | [number, number], negate: boolean = false) {
    this._field = field;
    this._type = type;
    this._values = values;
    this._negate = negate;
  }

  match(stationData: StationData): boolean {
    let value = stationData.getField(this._field);
    
    if(value === undefined) {
      return false;
    }
    let match: boolean;
    if(this.type == "value") {
      match = (this.values as string[]).includes(value as string);
    }
    else {
      let range = this.values as [number, number];
      let castedValue = value as number;
      match = castedValue >= range[0] && castedValue < range[1];
    }
    if(this.negate){
      match = !match;
    }
    return match;
  }

  get field(): StationDataField {
    return this._field;
  }

  get type(): "value" | "range" {
    return this._type;
  }

  get values(): string[] | [number, number] {
    return this._values;
  }

  get negate(): boolean {
    return this._negate;
  }
}

export class StationViewportFilter {
  private _bounds: Signal<L.LatLngBounds | null>;

  constructor(bounds: Signal<L.LatLngBounds | null>) {
    this._bounds = bounds;
  }

  match(stationData: StationData): boolean {
    let bounds = this._bounds();
    if(!bounds) {
      return true;
    }
    let { lat, lng } = stationData.metadata;
    if(!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return false;
    }
    return bounds.contains([lat, lng]);
  }

  get bounds(): L.LatLngBounds | null {
    return this._bounds();
  }
}