import { Service } from '@angular/core';
import Qty from "js-quantities";

@Service()
export class ConversionCache {
  private cache = new Map<string, Qty.Converter>();


  getUnitConverter(fromUnit: string, toUnit: string): Qty.Converter {
    let key = `${fromUnit}:${toUnit}`;
    let converter = this.cache.get(key);
    if(!converter) {
      converter = Qty.swiftConverter(fromUnit, toUnit);
      this.cache.set(key, converter);
    }
    return converter;
  }
}
