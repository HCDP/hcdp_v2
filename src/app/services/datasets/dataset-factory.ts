import { effect, inject, Service, Injector, resource, ResourceRef, runInInjectionContext } from '@angular/core';
import { UrlStateManager } from '../state/url-state-manager';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { HCDPDataset } from '../../models/datasets/dataset';
import { HCDPDatasetDefinition } from '../../models/datasets/recipe';
import { toSignal } from '@angular/core/rxjs-interop';

@Service()
export class DatasetFactory {
  private urlStateManager = inject(UrlStateManager)
  private http = inject(HttpClient);
  private injector = inject(Injector);
  // get paths as signal to trigger dataset resource
  private pathParams = this.urlStateManager.paths;

  // resource binds the signal state to an async loader
  private datasetData = resource<HCDPDataset, string>({
    // param triggers
    params: () => this.pathParams().dataset as string,
    
    // loader handles async loading of data
    loader: async ({ params: datasetId }) => {
      // no id, enter error state, router should prevent this
      if(!datasetId) {
        throw new Error("No dataset ID provided in URL");
      }

      // Check if cached, return if it is
      if(this.datasetCache[datasetId]) {
        return this.datasetCache[datasetId];
      }
      // Otherwise validate path definition path exists (router should also ensure this is valid)
      let dsDefPath = this.DS_DEF_INDEX[datasetId];
      if (!dsDefPath) {
        throw new Error(`Dataset definition path for '${datasetId}' not found.`);
      }

      // load the dataset definition and generate the dataset
      let dsDef = await this.loadDatasetDef(dsDefPath);
      let dsObject = this.generateDataset(dsDef);

      // wait for initial async data before caching so failures aren't stuck in cache
      await dsObject.data;

      // add to the cache
      this.datasetCache[datasetId] = dsObject;
      return dsObject;
    }
  });


  public readonly dataset: ResourceRef<HCDPDataset | undefined> = this.datasetData;

  private datasetCache: Record<string, HCDPDataset | null> = {};

  public readonly DEFAULT_DS_ID = "contemporary-rainfall-daily";

  public readonly DS_DEF_INDEX: Record<string, string> = {
    // Time-Dependent Variables
    "contemporary-rainfall-daily": "assets/datasets/time-dependent-variables/contemporary-rainfall/contemporary-rainfall-daily.json",
    "contemporary-rainfall-daily-anomaly": "assets/datasets/time-dependent-variables/contemporary-rainfall/contemporary-rainfall-daily-anomaly.json",
    "contemporary-rainfall-monthly": "assets/datasets/time-dependent-variables/contemporary-rainfall/contemporary-rainfall-monthly.json",
    "legacy-rainfall-monthly": "assets/datasets/time-dependent-variables/legacy-rainfall/legacy-rainfall-monthly.json",
    "tmin-daily": "assets/datasets/time-dependent-variables/minimum-temperature/tmin-daily.json",
    "tmin-monthly": "assets/datasets/time-dependent-variables/minimum-temperature/tmin-monthly.json",
    "tmax-daily": "assets/datasets/time-dependent-variables/maximum-air-temperature/tmax-daily.json",
    "tmax-monthly": "assets/datasets/time-dependent-variables/maximum-air-temperature/tmax-monthly.json",
    "tavg-daily": "assets/datasets/time-dependent-variables/average-air-temperature/tavg-daily.json",
    "tavg-monthly": "assets/datasets/time-dependent-variables/average-air-temperature/tavg-monthly.json",
    "rh-2pm-avg": "assets/datasets/time-dependent-variables/relative-humidity/rh-2pm-avg.json",
    "spi-1-month": "assets/datasets/time-dependent-variables/standardized-precipitation-index/spi-1-month.json",
    "spi-3-month": "assets/datasets/time-dependent-variables/standardized-precipitation-index/spi-3-month.json",
    "spi-6-month": "assets/datasets/time-dependent-variables/standardized-precipitation-index/spi-6-month.json",
    "spi-9-month": "assets/datasets/time-dependent-variables/standardized-precipitation-index/spi-9-month.json",
    "spi-12-month": "assets/datasets/time-dependent-variables/standardized-precipitation-index/spi-12-month.json",
    "spi-24-month": "assets/datasets/time-dependent-variables/standardized-precipitation-index/spi-24-month.json",
    "spi-36-month": "assets/datasets/time-dependent-variables/standardized-precipitation-index/spi-36-month.json",
    "spi-60-month": "assets/datasets/time-dependent-variables/standardized-precipitation-index/spi-60-month.json",
    "ndvi-daily": "assets/datasets/time-dependent-variables/ndvi/ndvi-daily.json",
    "wildfire-potential-index-daily": "assets/datasets/time-dependent-variables/wildfire-potential-index/wildfire-potential-index-daily.json",
    "wildfire-potential-index-forecast": "assets/datasets/time-dependent-variables/wildfire-potential-index/wildfire-potential-index-forecast.json",

    // Climate Averages — Rainfall
    "climatology-legacy-rainfall-annual": "assets/datasets/climate-averages/rainfall/climatology-legacy-rainfall-annual.json",
    "climatology-contemporary-rainfall-annual": "assets/datasets/climate-averages/rainfall/climatology-contemporary-rainfall-annual.json",
    "climatology-contemporary-rainfall-decadal": "assets/datasets/climate-averages/rainfall/climatology-contemporary-rainfall-decadal.json",
    "climatology-legacy-rainfall-monthly": "assets/datasets/climate-averages/rainfall/climatology-legacy-rainfall-monthly.json",
    "climatology-contemporary-rainfall-monthly": "assets/datasets/climate-averages/rainfall/climatology-contemporary-rainfall-monthly.json",
    "climatology-contemporary-rainfall-seasonal": "assets/datasets/climate-averages/rainfall/climatology-contemporary-rainfall-seasonal.json",

    // Climate Averages — Maximum Air Temperature
    "climatology-legacy-tmax-annual": "assets/datasets/climate-averages/maximum-air-temperature/climatology-legacy-tmax-annual.json",
    "climatology-contemporary-tmax-annual": "assets/datasets/climate-averages/maximum-air-temperature/climatology-contemporary-tmax-annual.json",
    "climatology-contemporary-tmax-seasonal": "assets/datasets/climate-averages/maximum-air-temperature/climatology-contemporary-tmax-seasonal.json",
    "climatology-legacy-tmax-monthly": "assets/datasets/climate-averages/maximum-air-temperature/climatology-legacy-tmax-monthly.json",
    "climatology-contemporary-tmax-monthly": "assets/datasets/climate-averages/maximum-air-temperature/climatology-contemporary-tmax-monthly.json",
    "climatology-contemporary-tmax-decadal": "assets/datasets/climate-averages/maximum-air-temperature/climatology-contemporary-tmax-decadal.json",

    // Climate Averages — Minimum Air Temperature
    "climatology-legacy-tmin-annual": "assets/datasets/climate-averages/minimum-air-temperature/climatology-legacy-tmin-annual.json",
    "climatology-contemporary-tmin-annual": "assets/datasets/climate-averages/minimum-air-temperature/climatology-contemporary-tmin-annual.json",
    "climatology-contemporary-tmin-seasonal": "assets/datasets/climate-averages/minimum-air-temperature/climatology-contemporary-tmin-seasonal.json",
    "climatology-legacy-tmin-monthly": "assets/datasets/climate-averages/minimum-air-temperature/climatology-legacy-tmin-monthly.json",
    "climatology-contemporary-tmin-monthly": "assets/datasets/climate-averages/minimum-air-temperature/climatology-contemporary-tmin-monthly.json",
    "climatology-contemporary-tmin-decadal": "assets/datasets/climate-averages/minimum-air-temperature/climatology-contemporary-tmin-decadal.json",

    // Climate Averages — Average Air Temperature
    "climatology-legacy-tmean-annual": "assets/datasets/climate-averages/average-air-temperature/climatology-legacy-tmean-annual.json",
    "climatology-contemporary-tmean-annual": "assets/datasets/climate-averages/average-air-temperature/climatology-contemporary-tmean-annual.json",
    "climatology-contemporary-tmean-seasonal": "assets/datasets/climate-averages/average-air-temperature/climatology-contemporary-tmean-seasonal.json",
    "climatology-legacy-tmean-monthly": "assets/datasets/climate-averages/average-air-temperature/climatology-legacy-tmean-monthly.json",
    "climatology-contemporary-tmean-monthly": "assets/datasets/climate-averages/average-air-temperature/climatology-contemporary-tmean-monthly.json",
    "climatology-contemporary-tmean-decadal": "assets/datasets/climate-averages/average-air-temperature/climatology-contemporary-tmean-decadal.json",

    // Future Climate Projections — Dynamical Downscaling
    "ds-dynamical-rainfall-annual": "assets/datasets/future-climate-projections/dynamical-downscaling/rainfall-projections/ds-dynamical-rainfall-annual.json",
    "ds-dynamical-rainfall-wet": "assets/datasets/future-climate-projections/dynamical-downscaling/rainfall-projections/ds-dynamical-rainfall-wet.json",
    "ds-dynamical-rainfall-dry": "assets/datasets/future-climate-projections/dynamical-downscaling/rainfall-projections/ds-dynamical-rainfall-dry.json",
    "ds-dynamical-temperature-annual": "assets/datasets/future-climate-projections/dynamical-downscaling/temperature-projections/ds-dynamical-temperature-annual.json",

    // Future Climate Projections — Statistical Downscaling
    "ds-statistical-rainfall-annual": "assets/datasets/future-climate-projections/statistical-downscaling/rainfall-projections/ds-statistical-rainfall-annual.json",
    "ds-statistical-rainfall-wet": "assets/datasets/future-climate-projections/statistical-downscaling/rainfall-projections/ds-statistical-rainfall-wet.json",
    "ds-statistical-rainfall-dry": "assets/datasets/future-climate-projections/statistical-downscaling/rainfall-projections/ds-statistical-rainfall-dry.json",
    "ds-statistical-temperature-annual": "assets/datasets/future-climate-projections/statistical-downscaling/temperature-projections/ds-statistical-temperature-annual.json"
  };

  constructor() {
    effect((onCleanup) => {
      const currentDataset = this.datasetData.value();
      
      if(currentDataset) {
        // activate the dataset
        currentDataset.activate();
        // when the dataset changes onCleanup will trigger
        onCleanup(() => {
        // deactivate the dataset
          currentDataset.deactivate();
        });
      }

    });
  }

  private async loadDatasetDef(path: string) {
    const dataListener = this.http.get<HCDPDatasetDefinition>(path);
    const dsData = await firstValueFrom(dataListener);
    return dsData;
  }

  private generateDataset(dsDef: HCDPDatasetDefinition): HCDPDataset {
    // create dataset
    let dataset = runInInjectionContext(this.injector, () => {
      return new HCDPDataset(dsDef);
    })
    return dataset;
  }
}
