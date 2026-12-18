import { Component, computed, inject } from "@angular/core";
import { TabBase } from "../tab-base/tab-base";
import { HCDPDataset, HCDPDatasetStaticVisualization, HCDPDatasetTimeseriesVisualization, HCDPDatasetVisualization } from "../../../models/datasets/dataset";
import { ApiHandler } from "../../../services/requests/api-handler";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { DecimalPipe } from "@angular/common";
import { MatTableModule } from "@angular/material/table";
import { MatCardModule } from "@angular/material/card";
import { MatIconModule } from "@angular/material/icon";
import { RasterData } from "../../../models/leaflet/rasterData";
import { Statistics } from "../../../models/general/stats";
import { Timeseries } from "../../timeseries/timeseries";


@Component({
  imports: [ Timeseries, MatProgressSpinnerModule, DecimalPipe, MatTableModule, MatCardModule, MatIconModule ],
  selector: 'app-charts',
  styleUrl: './charts.scss',
  templateUrl: './charts.html',
})
export class Charts extends TabBase {
  apiHandler = inject(ApiHandler);

  displayedColumns: string[] = ["metric", "value"];

  castDataset = computed(() => {
    let dataset = this.dataset() as HCDPDatasetTimeseriesVisualization | HCDPDatasetStaticVisualization;
    return dataset;
  });

  timeseriesDataset = computed(() => {
    let dataset = this.castDataset()
    return dataset.type === "timeseries" ? dataset as HCDPDatasetTimeseriesVisualization : null;
  });

  unitHandler = computed(() => {
    return this.castDataset().unitHandler;
  });

  units = computed(() => {
    return this.unitHandler().unit();
  });

  rasterData = computed(() => {
    let rasterStreams = this.castDataset().dataStreams.getStreamsOfType("raster");
    // assume one for now
    for(let streamId in rasterStreams) {
      if(rasterStreams[streamId].hasValue()) {
        let rasterData: RasterData = rasterStreams[streamId].value();
        return rasterData;
      }
    }
    return undefined;
  });

  statsDataSource = computed(() => {
    const data = this.rasterData()?.stats;

    // Return empty array if data isn't loaded yet
    if(!data) return [];

    return this.getStatisticsBlock(data);
  });

  subtext = computed(() => {
    let dataset = this.castDataset();
    let label = dataset.valueLabel();
    return label;
  });

  mapStatLabel = computed(() => {
    let dataset = this.castDataset();
    let controller = dataset.dataState.getControl("date");
    let label = "Map Statistics";
    if(controller) {
      label = `${controller.stringValue} ${label}`;
    }
    return label;
  });


  getStatisticsBlock(stats: Statistics) {
    return [
      { metric: "Minimum", value: stats.min },
      { metric: "Maximum", value: stats.max },
      { metric: "Mean", value: stats.mean },
      { metric: "Standard Deviation", value: stats.stddev }
    ];
  }
}
