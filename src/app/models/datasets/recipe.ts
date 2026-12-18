import { DateTimeUnit } from "luxon";
import { HCDPTimeseriesData } from "./timeseries";

export interface HCDPDatasetDefinition {
  id: string;
  label: string;
  datatypeLabel: string;
  description: string;
  layout: HCDPLayout;
}

export type HCDPVisSchema = "timeseries" | "static";

export interface DataWarnings {
  experimental?: boolean;
  usage?: string;
}

export type HCDPLayout = {
  schema: "timeseries";
  warnings?: DataWarnings;
  data: TimeseriesSchemaData;
} | {
  schema: "static";
  warnings?: DataWarnings;
  data: StaticSchemaData;
};

export interface StaticSchemaData {
  visualization: VisualizationData;
  export: ExportData;
}

export interface TimeseriesSchemaData extends StaticSchemaData {
  timeseries: TimeseriesData;
}

export interface TimeseriesData {
  // static start and end dates in iso format
  range?: [string | null, string | null];
  defaultDate?: string;
  period: {
    unit: DateTimeUnit;
    interval: number;
  };
}

export interface VisualizationData {
  sources: DataStreamRecipe[];
  detailBlocks?: DetailBlock[];
  datasetParams: Record<string, string>;
  units: UnitData;
  options: DataOptions;
  mapLayers: LayerData[];
}

export type DataStreamType = "stations" | "raster" | "text";

export interface DataStreamRecipe {
  id: string;
  type: DataStreamType;
  // what controls trigger this datastream
  bind: string[];
  // other static params
  staticParams: Record<string, string>;
}

export interface DetailBlock {
  label: string;
  sourceType: "stream" | "static";
  source: string;
}

export interface RangeData {
  standard: [number, number];
  extreme?: [number, number];
  limits: [number | null, number | null];
}

export type ColorPalette = "diverging" | "sequential" | "increasing";

export interface UnitDetails {
  id: string;
  name: string;
  shortName?: string;
  system?: string;
  range?: RangeData;
  palette: ColorPalette;
  reverseColors?: boolean;
}

export interface UnitData {
  defaultValue?: string;
  convertFrom?: string | null;
  units: UnitDetails[];
}

export type ControlType = "date" | "list" | "units";

export interface ListControlValue {
  id: string;
  label: string;
  description: string;
}

export interface ControlValuesTypeMap {
  units: UnitDetails[];
  list: ListControlValue[];
  date: HCDPTimeseriesData;
}

export type OptionControlData<T extends ControlType> = {
  id: string;
  label: string;
  description: string;
  type: T;
  values: ControlValuesTypeMap[T];
};

export type AnyOptionControlData = {
  [K in ControlType]: OptionControlData<K>;
}[ControlType];

export interface DataOptions {
  defaults: Record<string, string>;
  controls: AnyOptionControlData[];
}

export interface LayerData {
  stream: string;
  label: string;
}

export interface ExportData {
  fileTypes: Record<string, FileTypeData>;
  files: FileGroup[];
}

export interface FileTypeData {
  label: string;
  ext: string;
  description: string;
}

export interface FileGroup {
  properties: FileProperty[];
  files: FileDetails[];
}

export interface FileProperty {
  id: string;
  fieldTag: string;
  label: string;
  description: string;
  defaults: string[];
  values: FilePropertyValue[];
}

export interface FilePropertyValue {
  id: string;
  label: string;
  description: string;
}

export interface FileDetails {
  id: string;
  fileTag: string;
  label: string;
  description: string;
  fileType: string;
  requires: string[];
  fileParams: Record<string, string>;
}