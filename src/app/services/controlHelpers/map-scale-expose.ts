import { Service, inject, signal, computed } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import { MapState } from "../../models/datasets/mapState";
import { ColorScale } from "../../models/leaflet/colors";
import { ColorStore } from "../colors/color-store";
import { MapScaleConfig } from "../../dialogs/map-scale-config/map-scale-config";

@Service()
export class MapScaleExpose {
  private readonly colorStore = inject(ColorStore);
  private readonly dialog = inject(MatDialog);

  private readonly _mapState = signal<MapState | null>(null);
  private readonly _dynamicRange = signal<[number, number] | undefined>(undefined, {
    equal: (a, b) => {
      if(a === b) return true;
      if(!a || !b) return false;
      return Object.is(a[0], b[0]) && Object.is(a[1], b[1]);
    }
  });

  readonly mapState = this._mapState.asReadonly();
  readonly dynamicRange = this._dynamicRange.asReadonly();

  readonly activeScale = computed<ColorScale | null>(() => {
    const state = this._mapState();
    const dynRange = this._dynamicRange();
    if(!state) {
      return null;
    }

    const range = state.getResolvedRange(dynRange);

    return this.colorStore.getColorScale(
      state.colorScheme,
      range,
      state.reverseColorScale,
      state.domainScale
    );
  });

  setContext(state: MapState, dynamicRange?: [number, number]): void {
    this._mapState.set(state);
    this._dynamicRange.set(dynamicRange);
  }

  setDynamicRange(dynamicRange: [number, number] | undefined): void {
    this._dynamicRange.set(dynamicRange);
  }

  async openConfig(event?: Event): Promise<void> {
    event?.stopPropagation();

    const state = this._mapState();
    if(!state) {
      return;
    }

    const dialogRef = this.dialog.open(MapScaleConfig, {
      data: {
        state,
        mapRange: this._dynamicRange()
      }
    });

    await firstValueFrom(dialogRef.afterClosed());
  }
}