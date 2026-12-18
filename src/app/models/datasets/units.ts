import { inject, WritableSignal, linkedSignal, Signal, computed } from "@angular/core"
import { GlobalPreferenceManager } from "../../services/state/global-preference-manager"
import { ConversionCache } from "../../services/units/conversion-cache";
import Qty from "js-quantities";
import { UnitData, UnitDetails } from "./recipe";


export interface RangeData {
  standard: [number, number],
  extreme?: [number, number],
  custom: [number, number],
  limits: [number | null, number | null]
}


export class RangeHandler {
  private _rangeBasis: RangeData | null;
  private _ranges: WritableSignal<RangeData>;
  private _unitData: UnitData;
  private _unitHandler: UnitHandler;

  constructor(unitData: UnitData, unitHandler: UnitHandler) {
    this._unitData = unitData;
    this._unitHandler = unitHandler;
    let { units, convertFrom } = unitData;
    if(convertFrom) {
      let conversionBasisDetails = units.find((details: UnitDetails) => details.id === convertFrom);
      if(!conversionBasisDetails) {
        throw new Error("Conversion basis could not be found");
      }
      let { range } = conversionBasisDetails;
      if(!range) {
        throw new Error("Conversion basis has no defined range");
      }

      let { standard, extreme, limits } = range;
      this._rangeBasis = {
        standard: [...standard],
        extreme: extreme ? [...extreme] : undefined,
        custom: [...standard],
        limits: [...limits]
      }
    }
    else {
      // no conversion basis defined, all units must provide their own range definitions, validate
      if(!units.every((value: UnitDetails) => value.range)) {
        throw new Error("No conversion basis provided and some units do not provide a range");
      }
      this._rangeBasis = null;
    }

    this._ranges = linkedSignal(() => {
      let unit = unitHandler.unit();
      let convertedRanges: RangeData;
      // if a conversion basis is defined, convert all range data from the conversion basis
      if(convertFrom && this._rangeBasis) {
        let { standard, extreme, custom, limits } = this._rangeBasis;
        // if set unit is not the conversion basis, convert values
        if(convertFrom !== unit.id) {
          convertedRanges = {
            standard: [...this._unitHandler.convertToDisplay(standard)] as [number, number],
            extreme: extreme ? [...this._unitHandler.convertToDisplay(extreme)] as [number, number] : undefined,
            custom: [...this._unitHandler.convertToDisplay(custom)] as [number, number],
            limits: [
              limits[0] === null ? null : this._unitHandler.convertToDisplay(limits[0]),
              limits[1] === null ? null : this._unitHandler.convertToDisplay(limits[1])
            ]
          }
        }
        // otherwise use conversion basis values directly
        else {
          convertedRanges = {
            standard: [...standard],
            extreme: extreme ? [...extreme] : undefined,
            custom: [...custom],
            limits: [...limits]
          }
        }
      }
      // otherwise derive from unit data, custom range cannot be converted in this case so just reset to standard range
      else {
        // range must exist and should have been validated by unit handler
        let { standard, extreme, limits } = unit.range!;
        convertedRanges = {
          standard: [...standard],
          extreme: extreme ? [...extreme] : undefined,
          custom: [...standard],
          limits: [...limits]
        }
      }
      return convertedRanges;
    });
  }

  set customRangeLow(low: number) {
    this.customRange = [low, this._ranges().custom[1]];
  }

  set customRangeHigh(high: number) {
    this.customRange = [this._ranges().custom[0], high];
  }

  set customRange(range: [number, number]) {
    let { convertFrom } = this._unitData;
    let unit = this._unitHandler.unit();
    if(convertFrom && this._rangeBasis) {
      let convertedRange: [number, number];
      // if already in conversion basis directly set to provided custom range 
      if(convertFrom === unit.id) {
        convertedRange = [...range];
      }
      // otherwise convert custom range to conversion basis
      else {
        convertedRange = this._unitHandler.convertToBasis(range) as [number, number];
      }
      this._rangeBasis.custom = convertedRange
    }

    let { standard, extreme, limits } = this._ranges();
    this._ranges.set({
      standard: [...standard],
      extreme: extreme ? [...extreme] : undefined,
      custom: [...range],
      limits: [...limits]
    });
  }

  get ranges() {
    return this._ranges.asReadonly();
  }
}










export class UnitHandler {
  private globalPreferenceManager = inject(GlobalPreferenceManager);
  private unitConverterCache = inject(ConversionCache);

  private _unitData: UnitData;
  private _unitDetails: WritableSignal<UnitDetails>;
  private _valueConverters: Signal<{
    toBasis: Qty.Converter,
    toDisplay: Qty.Converter
  } | null>;

  constructor(unitData: UnitData) {
    this._unitData = unitData;

    let { defaultValue, units, convertFrom } = unitData;
    
    if(units.length < 1) {
      throw new Error("No units provided. Unitless data should define a unit object with no shortname.");
    }

    let fallbackUnit = defaultValue ? this.getUnitById(defaultValue) : units[0];
    if(!fallbackUnit) {
      throw new Error("Default unit not found");
    }
    

    // set the units to the preferred units when the global preferences change
    this._unitDetails = linkedSignal<string | undefined, UnitDetails>({
      source: () => this.globalPreferenceManager.preferences().preferredUnit,
      computation: (preferredSystem: string | undefined, previous) => {
        if(preferredSystem) {
          let preferred = this.getUnitBySystem(preferredSystem);
          if(preferred) {
            return preferred;
          }
        }
        if(previous) {
          return previous.value;
        }
        return fallbackUnit;
      }
    });

    this._valueConverters = computed(() => {
      let unit = this._unitDetails();
      if(!convertFrom || unit.id === convertFrom) {
        return null;
      }
      return {
        toBasis: this.unitConverterCache.getUnitConverter(unit.id, convertFrom),
        toDisplay: this.unitConverterCache.getUnitConverter(convertFrom, unit.id)
      };
    });
  }


  get unit() {
    return this._unitDetails.asReadonly();
  }

  get units() {
    return this._unitData.units;
  }

  getUnitById(unit: string): UnitDetails | undefined {
    return this._unitData.units.find((details: UnitDetails) => details.id === unit);
  }

  getUnitBySystem(system: string): UnitDetails | undefined {
    return this._unitData.units.find((details: UnitDetails) => details.system === system);
  }

  setUnitById(unit: string): boolean {
    let unitDetails = this.getUnitById(unit);
    if(!unitDetails) {
      return false;
    }
    return this.setUnit(unitDetails);
  }

  setUnitBySystem(system: string): boolean {
    let unitDetails = this.getUnitBySystem(system)
    if(!unitDetails) {
      return false;
    }
    return this.setUnit(unitDetails);
  }

  private setUnit(unit: UnitDetails): boolean {
    if(unit === this._unitDetails()) {
      return false;
    }
    this._unitDetails.set(unit);
    return true;
  }



  convertToBasis(displayValue: number): number;
  convertToBasis(displayValues: number[]): number[];
  convertToBasis(displayValueOrValues: number | number[]): number | number[] {
    let converters = this._valueConverters();
    if(converters === null) {
      return displayValueOrValues;
    }
    return converters.toBasis(displayValueOrValues as any);
  }

  convertToDisplay(basisValue: number): number;
  convertToDisplay(basisValues: number[]): number[];
  convertToDisplay(basisValueOrValues: number | number[]): number | number[] {
    let converters = this._valueConverters();
    if(converters === null) {
      return basisValueOrValues;
    }
    return converters.toDisplay(basisValueOrValues as any);
  }

  shouldConvert() {
    return this._valueConverters() !== null;
  }
}