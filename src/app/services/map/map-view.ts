import { computed, Service, signal } from '@angular/core';
import * as L from 'leaflet';

export interface MapViewport {
  bounds: L.LatLngBounds,
  center: L.LatLng,
  zoom: number
}

@Service()
export class MapView {
  private readonly _viewport = signal<MapViewport | null>(null, {
    equal: (a, b) => {
      if(a === b) return true;
      if(!a || !b) return false;
      return a.zoom === b.zoom && a.center.equals(b.center) && a.bounds.equals(b.bounds);
    }
  });

  readonly viewport = this._viewport.asReadonly();

  readonly bounds = computed(() => this._viewport()?.bounds ?? null, {
    equal: (a, b) => {
      if(a === b) return true;
      if(!a || !b) return false;
      return a.equals(b);
    }
  });

  readonly center = computed(() => this._viewport()?.center ?? null, {
    equal: (a, b) => {
      if(a === b) return true;
      if(!a || !b) return false;
      return a.equals(b);
    }
  });

  readonly zoom = computed(() => this._viewport()?.zoom ?? null);

  setViewport(viewport: MapViewport | null): void {
    this._viewport.set(viewport);
  }
}