import { Component, computed, ChangeDetectionStrategy, inject } from '@angular/core';
import { TabBase } from '../tab-base/tab-base';
import { DatetimeControl } from '../../controls/datetime-control/datetime-control';
import { HCDPVisSubtypes } from '../../../models/datasets/dataset';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatChipsModule } from '@angular/material/chips';
import { MapScaleExpose } from '../../../services/controlHelpers/map-scale-expose';
import { MatButtonModule } from '@angular/material/button';

@Component({
  selector: 'app-dataset-options',
  imports: [ DatetimeControl, MatChipsModule, MatTooltipModule, MatIconModule, MatProgressSpinnerModule, MatButtonModule ],
  templateUrl: './dataset-options.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './dataset-options.scss',
})
export class DatasetOptions extends TabBase {
  scaleService = inject(MapScaleExpose);

  typedDataset = computed(() => {
    return this.dataset() as HCDPVisSubtypes;
  });

  timeseriesData = computed(() => {
    let dataset = this.typedDataset();
    if("timeseriesData" in dataset) {
      return dataset.timeseriesData;
    }
    return undefined;
  });

  controls = computed(() => {
    const controller = this.typedDataset().dataState;
    // extract controller state objects
    const state = controller.getControls();
    return state;
  });
}
