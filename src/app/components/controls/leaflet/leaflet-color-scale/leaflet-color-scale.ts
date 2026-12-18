import { Component, effect, inject, input, ElementRef, viewChild, ChangeDetectionStrategy } from '@angular/core';
import { Control, ControlPosition, Map } from 'leaflet';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule}  from '@angular/material/icon';
import { MapScaleExpose } from "../../../../services/controlHelpers/map-scale-expose";
import { ColorScaleDisplay } from '../color-scale-display/color-scale-display';

@Component({
  selector: 'app-leaflet-color-scale',
  imports: [MatButtonModule, MatIconModule, ColorScaleDisplay],
  templateUrl: './leaflet-color-scale.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './leaflet-color-scale.scss',
})
export class LeafletColorScale {
  readonly scaleService = inject(MapScaleExpose);

  map = input.required<Map>();
  label = input.required<string>();
  position = input<ControlPosition>('bottomright');

  legendContainer = viewChild.required<ElementRef<HTMLDivElement>>('legendContainer');

  constructor() {
    effect((onCleanup) => {
      const mapInstance = this.map();
      const position = this.position();
      const el = this.legendContainer().nativeElement;

      const LegendControl = Control.extend({
        onAdd: () => el,
      });

      const control = new LegendControl({ position });
      control.addTo(mapInstance);

      onCleanup(() => {
        mapInstance.removeControl(control);
      });
    });
  }
}