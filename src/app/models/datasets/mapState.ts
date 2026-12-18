import { inject, linkedSignal, signal, WritableSignal } from "@angular/core";
import { ColorScheme, ColorStore } from "../../services/colors/color-store";
import { LayerData, UnitDetails } from "./recipe";
import { RangeHandler, UnitHandler } from "./units";

export type DataRangeType = "standard" | "extreme" | "custom";

export interface ScaleConfigurationData {
  color: ColorScheme;
  reverse: boolean;
  usePseudoLog: boolean;
  dataRangeType: DataRangeType;
  lockBounds: [boolean, boolean];
  range: [number, number];
}

type InternalScaleConfig = Omit<ScaleConfigurationData, "range">;

export class MapState {
  private colorStore = inject(ColorStore);

  private _layers: LayerData[];
  private _rangeHandler: RangeHandler;
  private _unitHandler: UnitHandler;
  private _opacity: WritableSignal<number>;
  private _config: WritableSignal<InternalScaleConfig>;

  constructor(layers: LayerData[], rangeHandler: RangeHandler, unitHandler: UnitHandler) {
    this._layers = layers;
    this._rangeHandler = rangeHandler;
    this._unitHandler = unitHandler;
    this._opacity = signal(75);

    this._config = linkedSignal<UnitDetails, InternalScaleConfig>({
      source: () => this._unitHandler.unit(),
      computation: (unit, previous) => {
        const availableColors = this.colorStore.getPaletteColorSchemes(unit.palette);
        const unitReverse = unit.reverseColors ?? false;

        if(!previous) {
          return {
            color: availableColors[0],
            reverse: unitReverse,
            usePseudoLog: false,
            dataRangeType: "standard",
            lockBounds: [false, false]
          };
        }

        const paletteChanged = previous.source.palette !== unit.palette;
        const reverseDefChanged = (previous.source.reverseColors ?? false) !== unitReverse;

        return {
          ...previous.value,
          color: (!paletteChanged && availableColors.includes(previous.value.color))
            ? previous.value.color
            : availableColors[0],
          reverse: (paletteChanged || reverseDefChanged)
            ? unitReverse
            : previous.value.reverse
        };
      }
    });
  }

  private syncCustomRange(range: [number, number], lockBounds: [boolean, boolean]) {
    let currentCustom = this._rangeHandler.ranges().custom;
    let updateLow = !lockBounds[0] && range[0] !== currentCustom[0];
    let updateHigh = !lockBounds[1] && range[1] !== currentCustom[1];

    if(updateLow && updateHigh) {
      this._rangeHandler.customRange = range;
    }
    else if(updateLow) {
      this._rangeHandler.customRangeLow = range[0];
    }
    else if(updateHigh) {
      this._rangeHandler.customRangeHigh = range[1];
    }
  }

  // --- Range & Static Data Getters ---

  get extremeRange(): [number, number] | undefined {
    return this._rangeHandler.ranges().extreme;
  }

  get standardRange(): [number, number] {
    return this._rangeHandler.ranges().standard;
  }

  get customRange(): [number, number] {
    return this._rangeHandler.ranges().custom;
  }

  get lockBounds(): [boolean, boolean] {
    return this._config().lockBounds;
  }

  set lockBounds(value: [boolean, boolean]) {
    this._config.update(cfg => ({ ...cfg, lockBounds: [...value] }));
  }

  get limits(): [number | null, number | null] {
    return this._rangeHandler.ranges().limits;
  }

  get colors(): ColorScheme[] {
    return this.colorStore.getPaletteColorSchemes(this._unitHandler.unit().palette);
  }

  get layers(): LayerData[] {
    return this._layers;
  }

  public pseudoLog(value: number, base = Math.E) {
    const lnValue = Math.sign(value) * Math.log1p(Math.abs(value));
    return lnValue / Math.log(base);
  }

  // Resolves the final [number, number] range against actual map data bounds when locked
  public getResolvedRange(mapDataBounds?: [number, number]): [number, number] {
    let baseRange = this.range;
    if(this._config().dataRangeType !== "custom" || !mapDataBounds) {
      return baseRange;
    }
    let [lockMin, lockMax] = this._config().lockBounds;
    return [
      lockMin ? mapDataBounds[0] : baseRange[0],
      lockMax ? mapDataBounds[1] : baseRange[1]
    ];
  }

  // --- State Variable Getters/Setters ---

  get opacity() {
    return this._opacity();
  }

  set opacity(value: number) {
    this._opacity.set(value);
  }

  // Bulk getter/setter for the dialog payload
  get config(): ScaleConfigurationData {
    return {
      ...this._config(),
      range: [...this._rangeHandler.ranges().custom]
    };
  }

  set config(newConfig: ScaleConfigurationData) {
    let { range, ...scaleConfig } = newConfig;
    const validColors = this.colors;
    const color = validColors.includes(scaleConfig.color) ? scaleConfig.color : validColors[0];
    this.syncCustomRange(range, scaleConfig.lockBounds);
    this._config.set({
      ...scaleConfig,
      color,
      lockBounds: [...scaleConfig.lockBounds]
    });
  }

  // --- Individual Config Getters/Setters ---

  get dataRangeType() {
    return this._config().dataRangeType;
  }

  set dataRangeType(value: DataRangeType) {
    this._config.update(cfg => ({ ...cfg, dataRangeType: value }));
  }

  get range(): [number, number] {
    let ranges = this._rangeHandler.ranges();
    switch(this._config().dataRangeType) {
      case "standard":
        return ranges.standard;
      case "extreme":
        return ranges.extreme ?? ranges.standard;
      case "custom":
        return ranges.custom;
    }
  }

  set range(value: [number, number]) {
    this.syncCustomRange(value, this._config().lockBounds);
  }

  get colorScheme() {
    return this._config().color;
  }

  set colorScheme(value: ColorScheme) {
    const validColors = this.colors;
    const nextColor = validColors.includes(value) ? value : validColors[0];
    this._config.update(cfg => ({ ...cfg, color: nextColor }));
  }

  get reverseColorScale() {
    return this._config().reverse;
  }

  set reverseColorScale(value: boolean) {
    this._config.update(cfg => ({ ...cfg, reverse: value }));
  }

  get usePseudoLog() {
    return this._config().usePseudoLog;
  }

  set usePseudoLog(value: boolean) {
    this._config.update(cfg => ({ ...cfg, usePseudoLog: value }));
  }

  get domainScale() {
    return this._config().usePseudoLog
      ? (value: number) => this.pseudoLog(value)
      : (value: number) => value;
  }
}