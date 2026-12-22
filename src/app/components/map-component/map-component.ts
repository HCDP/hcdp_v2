import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, input, signal, viewChild, untracked, EffectRef, ChangeDetectionStrategy } from "@angular/core";
import * as L from "leaflet";
import { LeafletCompassRose, RoseControlOptions } from "../controls/leaflet/leaflet-compass-rose/leaflet-compass-rose";
import { LeafletImageExport } from '../controls/leaflet/leaflet-image-export/leaflet-image-export';
import { AssetManager } from '../../services/util/asset-manager';
import { HCDPDatasetVisualization, HCDPVisSubtypes } from '../../models/datasets/dataset';
import { LeafletColorScale } from '../controls/leaflet/leaflet-color-scale/leaflet-color-scale';
import { RasterData } from '../../models/leaflet/rasterData';
import { ColorScale } from '../../models/leaflet/colors';
import { HCDPStationDataManager, StationData } from '../../models/datasets/stations';
import { RasterLayer, rasterLayer } from '../../models/leaflet/rasterLayer';
import { MatSliderModule } from '@angular/material/slider';
import { Spinner } from 'spin.js';
import { LayerData } from '../../models/datasets/recipe';
import { MapLocation } from '../../models/datasets/locationManager';
import { DataStreamManager } from '../../models/datasets/dataStreams';
import { Configuration } from '../../services/configuration/configuration';
import { LeafletHeader } from '../controls/leaflet/leaflet-header/leaflet-header';
import { FormsModule } from '@angular/forms';
import { ThrottleHandler } from '../../models/util/util';
import { ExperimentalBanner } from '../controls/experimental-banner/experimental-banner';
import { MapScaleExpose } from '../../services/map/map-scale-expose';
import { MapView } from "../../services/map/map-view";

@Component({
  selector: 'app-map-component',
  imports: [LeafletHeader, LeafletCompassRose, LeafletImageExport, LeafletColorScale, MatSliderModule, FormsModule, ExperimentalBanner],
  templateUrl: './map-component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './map-component.scss',
})
export class MapComponent {
  private injector = inject(Injector);
  private assetService = inject(AssetManager);
  private config = inject(Configuration);
  private scaleService = inject(MapScaleExpose);
  private mapViewService = inject(MapView);
  private destroyRef = inject(DestroyRef);

  private resizeThrottle = new ThrottleHandler(100);
  private opacityThrottle = new ThrottleHandler(50, true);

  imageContainer = input.required<ElementRef>();
  dataset = input.required<HCDPDatasetVisualization>();
  typedDataset = computed(() => {
    return this.dataset() as HCDPVisSubtypes;
  });
  tabManager = computed(() => {
    return this.dataset().tabManager;
  });

  valueLabel = computed(() => {
    return this.typedDataset().valueLabel();
  });

  isExperimental = computed(() => {
    return !!this.typedDataset().warnings?.experimental;
  });

  headerLabel = computed(() => {
    return this.dataset().label;
  });

  headerSublabel = computed(() => {
    let dateControl = this.typedDataset().dataState.getControl("date");
    if(dateControl) {
      return dateControl.stringValue;
    }
    return undefined;
  });

  readonly isSpinning = computed(() => {
    const dataset = this.typedDataset();
    if(!dataset || !dataset.dataStreams) return false;

    const manager = dataset.dataStreams;
    const layers = dataset.mapState?.layers || [];

    return layers.some((layer: LayerData) => {
      const resource = manager.getStream(layer.stream);
      return resource?.isLoading?.() ?? false;
    });
  });

  readonly mapOpacity = signal<number>(100);

  private mapSpinner = new Spinner({
    lines: 12,
    length: 10,
    width: 4,
    radius: 12,
    color: '#fff',
    zIndex: 1000
  });

  mapElement = viewChild.required<ElementRef<HTMLDivElement>>('mapElement');

  readonly mapRange = signal<[number, number] | undefined>(undefined, {
    equal: (a, b) => {
      if(a === b) return true;
      if(!a || !b) return false;
      return Object.is(a[0], b[0]) && Object.is(a[1], b[1]);
    }
  });

  private baseLayers: {[label: string]: L.TileLayer};
  private layerControl!: L.Control.Layers;

  private isPopupOpen = false;
  private isUpdatingLayers = false;
  private lastSelectedLocationKey: string | null = null;
  private activeLocationPopup: L.Popup | null = null;
  private pendingPanCancel: (() => void) | null = null;
  private skipFlyToKey: string | null = null;

  map = signal<L.Map | undefined>(undefined);
  roseOptions: RoseControlOptions;
  imageHiddenControls = ["leaflet-control-zoom", "leaflet-control-layers", "leaflet-control-export", "color-scale-config-btn"];

  private getLocationKey(selectedLoc: any): string | null {
    if(!selectedLoc) return null;
    if(selectedLoc.type === "map") {
      const { lat, lng } = selectedLoc.location as MapLocation;
      return `map:${lat},${lng}`;
    }
    if(selectedLoc.type === "station") {
      return `station:${selectedLoc.location.skn}`;
    }
    return null;
  }

  private cancelPendingPan() {
    this.pendingPanCancel?.();
    this.pendingPanCancel = null;
  }

  private panAndSelectLocation(
    mapInstance: L.Map,
    lat: number,
    lng: number,
    type: "map" | "station",
    location: any,
    locationKey: string
  ) {
    this.cancelPendingPan();

    const commitSelection = () => {
      this.pendingPanCancel = null;
      this.lastSelectedLocationKey = null;
      this.skipFlyToKey = locationKey;
      if(type === "map") {
        this.typedDataset().locationManager.selectLocation("map", location);
      }
      else {
        this.typedDataset().locationManager.selectLocation("station", location);
      }
    };

    const currentPt = mapInstance.latLngToContainerPoint(mapInstance.getCenter());
    const targetPt = mapInstance.latLngToContainerPoint([lat, lng]);
    if(currentPt.distanceTo(targetPt) < 1) {
      commitSelection();
      return;
    }

    let settled = false;
    let fallbackTimer: ReturnType<typeof setTimeout>;

    const cleanup = () => {
      clearTimeout(fallbackTimer);
      mapInstance.off('moveend', onMoveEnd);
      mapInstance.off('dragstart', onInterrupt);
    };

    const onMoveEnd = () => {
      if(settled) return;
      settled = true;
      cleanup();
      commitSelection();
    };

    const onInterrupt = () => {
      if(settled) return;
      settled = true;
      cleanup();
      this.pendingPanCancel = null;
    };

    this.pendingPanCancel = () => {
      if(settled) return;
      settled = true;
      cleanup();
      mapInstance.stop();
    };

    fallbackTimer = setTimeout(onMoveEnd, 900);

    mapInstance.once('moveend', onMoveEnd);
    mapInstance.once('dragstart', onInterrupt);

    mapInstance.flyTo([lat, lng], mapInstance.getZoom(), {
      animate: true,
      duration: 0.75
    });
  }

  constructor() {
    this.baseLayers = {
      "Satellite (Google)": L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { maxZoom: 20, zIndex: 1 }),
      "Street (Google)": L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', { maxZoom: 20, zIndex: 1 }),
      "World Imagery (ESRI)": L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, zIndex: 1 }),
      "USGS Topo (USGS)": L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16, zIndex: 1 }),
      "Shaded Relief (ESRI)": L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/{z}/{y}/{x}', { maxZoom: 13, zIndex: 1 })
    };

    let roseImage = "/images/hcdp_compass_rose.png";
    let roseURL = this.assetService.getAssetURL(roseImage);
    this.roseOptions = {
      image: roseURL,
      position: "bottomleft"
    };

    afterNextRender(() => {
      this.initMap();
    });

    effect(() => {
      const state = this.typedDataset().mapState;
      const range = this.mapRange();
      this.scaleService.setContext(state, range);
    });

    effect(() => {
      const map = this.map();
      const spinning = this.isSpinning();

      if(map) {
        if(spinning) {
          this.mapSpinner.spin(map.getContainer());
        }
        else {
          this.mapSpinner.stop();
        }
      }
    });

    effect((onCleanup) => {
      const element = this.imageContainer().nativeElement;

      const resizeObserver = new ResizeObserver(() => {
        this.resizeThrottle.run(this.invalidateSize.bind(this));
      });
      resizeObserver.observe(element);
      onCleanup(() => {
        resizeObserver.disconnect();
      });
    });


    // Dataset streams tracking effect
    effect((onDatasetCleanup) => {
      const map = this.map();
      const dataset = this.typedDataset();
      if(!map || !dataset) return;

      const datasetLayerGroup = L.layerGroup().addTo(map);
      let isCancelled = false;

      // --- Hover Effect State & Utilities ---
      let hoverTimeout: any;
      let hoverHighlightLayer: L.Layer | null = null;
      let hoverTooltip: L.Tooltip | null = null;

      const clearHoverEffect = () => {
        if(hoverTimeout) clearTimeout(hoverTimeout);
        if(hoverHighlightLayer) {
          map.removeLayer(hoverHighlightLayer);
          hoverHighlightLayer = null;
        }
        if(hoverTooltip) {
          map.removeLayer(hoverTooltip);
          hoverTooltip = null;
        }
      };

      // --- Map Mouse Event Listeners ---
      let lastHoverLatLng: L.LatLng | null = null;

      const onMapMouseMove = (e: L.LeafletMouseEvent) => {
        if(lastHoverLatLng && e.latlng.distanceTo(lastHoverLatLng) < 5) {
          return;
        }
        lastHoverLatLng = e.latlng;

        const mapContainer = map.getContainer();
        let hasDataUnderCursor = false;
        let activeRasterLayer: any = null;

        clearHoverEffect();

        // Check if hovering over a Leaflet marker/shape
        const isOverInteractiveLayer = (e.originalEvent.target as HTMLElement)
          .classList.contains('leaflet-interactive');

        if(isOverInteractiveLayer) {
          hasDataUnderCursor = true;
        }
        else {
          // Check raster data matrix
          datasetLayerGroup.eachLayer((layer: any) => {
            if(layer.geoPosToGridValue) {
              const value = layer.geoPosToGridValue(e.latlng.lat, e.latlng.lng);
              if(!isNaN(value)) {
                hasDataUnderCursor = true;
                activeRasterLayer = layer;
              }
            }
          });
        }

        if(hasDataUnderCursor) {
          mapContainer.classList.add('map-crosshair-cursor');

          hoverTimeout = setTimeout(() => {

            if(activeRasterLayer) {
              const value = activeRasterLayer.geoPosToGridValue(e.latlng.lat, e.latlng.lng);
              if(isNaN(value)) return;

              const displayValue = this.formatWithUnit(
                Number.isInteger(value) ? value : value.toFixed(2)
              );

              hoverTooltip = L.tooltip({
                permanent: true,
                direction: 'top',
                className: 'transient-hover-popup',
                interactive: false,
                opacity: 0.95
              })
              .setLatLng(e.latlng)
              .setContent(`<div style="padding: 2px 4px; font-weight: bold;">Value: ${displayValue}</div>`)
              .addTo(map);

              if(activeRasterLayer.getCellBoundsFromGeoPos) {
                const cellBounds = activeRasterLayer.getCellBoundsFromGeoPos(e.latlng);

                if(cellBounds) {
                  hoverHighlightLayer = L.rectangle(cellBounds, {
                    fillColor: "orange",
                    weight: 3,
                    opacity: 1,
                    color: "orange",
                    fillOpacity: 0.2,
                    interactive: false
                  }).addTo(map);
                }
              }
            }
          }, 1000);

        }
        else {
          mapContainer.classList.remove('map-crosshair-cursor');
        }
      };

      const onMapMouseOut = () => clearHoverEffect();

      // Attach the listeners to the map
      map.on('mousemove', onMapMouseMove);
      map.on('mouseout', onMapMouseOut);

      // --- Stream Handling ---
      const childEffects = this.handleDatasetStreams(map, datasetLayerGroup, () => isCancelled);

      // --- Complete Cleanup ---
      onDatasetCleanup(() => {
        isCancelled = true;
        this.cancelPendingPan();
        this.skipFlyToKey = null;
        this.mapRange.set(undefined);
        this.lastSelectedLocationKey = null;
        this.isPopupOpen = false;
        if(this.activeLocationPopup) {
          this.isUpdatingLayers = true;
          map.closePopup(this.activeLocationPopup);
          this.isUpdatingLayers = false;
          this.activeLocationPopup = null;
        }

        // wipe hover interactions and unbind map listeners
        clearHoverEffect();
        map.off('mousemove', onMapMouseMove);
        map.off('mouseout', onMapMouseOut);
        map.getContainer().classList.remove('map-crosshair-cursor');

        // destroy layers and child stream effects
        map.removeLayer(datasetLayerGroup);
        childEffects.forEach(eRef => eRef?.destroy());
      });
    });

    this.destroyRef.onDestroy(() => {
      this.cancelPendingPan();
      this.mapSpinner.stop();
      const map = this.map();
      if(map) {
        map.remove();
        this.map.set(undefined);
      }
    });
  }


  private initMap(): void {
    const map = L.map(this.mapElement().nativeElement, {
      layers: [this.baseLayers["Satellite (Google)"]],
      zoom: this.config.defaultZoom,
      center: this.config.mapCenter,
      attributionControl: false,
      minZoom: this.config.minZoom,
      maxBounds: this.config.mapBounds
    });

    const stationPane = map.createPane('stationPane');
    stationPane.style.zIndex = '620';

    this.map.set(map);

    map.on('popupclose', (e: L.PopupEvent) => {
      if(e.popup === this.activeLocationPopup && !this.isUpdatingLayers) {
        this.isPopupOpen = false;
      }
    });

    this.invalidateSize();

    const syncViewport = () => {
      const size = map.getSize();
      if(size.x <= 0 || size.y <= 0) {
        return;
      }
      this.mapViewService.setViewport({
        bounds: map.getBounds(),
        center: map.getCenter(),
        zoom: map.getZoom()
      });
    };
    map.on("moveend resize", syncViewport);
    syncViewport();

    L.control.scale({
      position: 'bottomleft',
      maxWidth: 200
    }).addTo(map);

    let CustomLayerControl = L.Control.Layers.extend({
      onAdd: function(this: any): HTMLElement {
        this._initLayout();
        this._addOpacitySlider();
        this._update();
        return this._container;
      },
      _addOpacitySlider: function(this: any) {
        let controlContainer = this._addContainer();
        let control = L.DomUtil.get("opacity-control");
        if(control) {
          controlContainer.appendChild(control);
          L.DomEvent.disableClickPropagation(controlContainer);
          L.DomEvent.on(controlContainer, "mousemove pointermove touchmove", L.DomEvent.stopPropagation);
        }
      },
      _addContainer: function(this: any) {
        let elements = this._container.getElementsByClassName('leaflet-control-layers-list');
        let controlContainer = L.DomUtil.create("div", "", elements[0]);
        return controlContainer;
      }
    }) as any;

    this.layerControl = new CustomLayerControl(this.baseLayers, undefined, {
      position: 'topright',
      collapsed: true
    }).addTo(map);
  }

  invalidateSize() {
    this.map()?.invalidateSize();
  }

  private formatWithUnit(formattedValue: string | number): string {
    const shortName = this.typedDataset().unitHandler.unit().shortName;
    return shortName ? `${formattedValue} ${shortName}` : `${formattedValue}`;
  }


  private handleDataLayer(dataStreamsManager: DataStreamManager, layer: LayerData, mapInstance: L.Map, datasetLayerGroup: L.LayerGroup) {
    let { stream, label } = layer;
    let type = dataStreamsManager.getStreamType(stream);
    let dataStream = dataStreamsManager.getStream(stream);

    let layerEffectRef: EffectRef;

    untracked(() => {
      layerEffectRef = effect((onLayerCleanup) => {
        if(!dataStream.hasValue()) {
          if(type === "raster") {
            this.mapRange.set(undefined);
          }
          return;
        }

        const data = dataStream.value();
        if(!data) {
          if(type === "raster") {
            this.mapRange.set(undefined);
          }
          return;
        }

        if(type === "raster") {
          const raster = data as RasterData;
          if(!Number.isFinite(raster.min) || !Number.isFinite(raster.max)) {
            this.mapRange.set(undefined);
            return;
          }
          this.mapRange.set([raster.min, raster.max]);
        }

        const initialScale = untracked(() => this.scaleService.activeScale());
        if(!initialScale) return;

        let layerData: {
          cleanupEvent: () => void;
          leafletLayer: L.Layer;
          updateColorScale: (colorScale: ColorScale) => void;
        };
        switch(type) {
          case "stations": {
            layerData = this.handleStationLayer(data, initialScale, mapInstance);
            break;
          }
          case "raster": {
            layerData = this.handleRasterLayer(data, initialScale, mapInstance);
            break;
          }
          default: {
            return;
          }
        }

        const { leafletLayer, cleanupEvent, updateColorScale } = layerData;

        datasetLayerGroup.addLayer(leafletLayer);
        this.layerControl.addOverlay(leafletLayer, label);

        let scaleEffect: EffectRef;
        untracked(() => {
          scaleEffect = effect(() => {
            const colorScale = this.scaleService.activeScale();
            if(colorScale) {
              updateColorScale(colorScale);
            }
          }, { injector: this.injector });
        });

        onLayerCleanup(() => {
          scaleEffect.destroy();
          cleanupEvent();
          datasetLayerGroup.removeLayer(leafletLayer);
          this.layerControl.removeLayer(leafletLayer);
        });
      }, { injector: this.injector });
    });
    return layerEffectRef!;
  }

  private setOpacity(layer: RasterLayer, opacity: number) {
    layer.setOpacity(opacity / 100);
    this.typedDataset().mapState.opacity = opacity;
  }

  private handleRasterLayer(data: RasterData, colorScale: ColorScale, mapInstance: L.Map) {
    const leafletLayer = rasterLayer({
      colorScale,
      data,
      zIndex: 10
    });

    let opacityEffect: EffectRef;
    let currentHighlight: L.Layer | null = null;
    let isLayerCleanedUp = false;

    untracked(() => {
      opacityEffect = effect(() => {
        this.mapOpacity();
        this.opacityThrottle.run(() => {
          if(!isLayerCleanedUp) {
            this.setOpacity(leafletLayer, untracked(() => this.mapOpacity()));
          }
        });
      }, { injector: this.injector });
    });

    // Map -> App Synchronization
    const onMapClick = (e: L.LeafletMouseEvent | any) => {
      const target = e.originalEvent?.target as HTMLElement | null;
      if(target?.classList?.contains('leaflet-interactive')) {
        return;
      }

      const value = leafletLayer.geoPosToGridValue(e.latlng.lat, e.latlng.lng);
      if(isNaN(value)) {
        return;
      }

      const loc = { lat: e.latlng.lat, lng: e.latlng.lng };
      const key = this.getLocationKey({ type: "map", location: loc })!;
      this.panAndSelectLocation(mapInstance, loc.lat, loc.lng, "map", loc, key);
    };

    mapInstance.on('click', onMapClick);

    const clearHighlight = () => {
      if(currentHighlight) {
        mapInstance.removeLayer(currentHighlight);
        currentHighlight = null;
      }
    };

    // Clear the box if the user manually closes the popup
    const onPopupClose = (e: L.PopupEvent) => {
      if(e.popup === this.activeLocationPopup && !this.isUpdatingLayers) {
        clearHighlight();
      }
    };
    mapInstance.on('popupclose', onPopupClose);

    // App -> Map Synchronization
    let selectionEffect: EffectRef;
    untracked(() => {
      selectionEffect = effect(() => {
        const selectedLoc = this.typedDataset().locationManager.location();
        const locationKey = this.getLocationKey(selectedLoc);
        const isNewLocation = locationKey !== this.lastSelectedLocationKey;

        clearHighlight();

        if(!selectedLoc) {
          this.lastSelectedLocationKey = null;
          this.isPopupOpen = false;
          mapInstance.closePopup();
          return;
        }

        if(selectedLoc.type === "map") {
          if(isNewLocation) {
            this.lastSelectedLocationKey = locationKey;
            this.isPopupOpen = true;
          }

          if(!this.isPopupOpen) {
            return;
          }

          const mapLocation = selectedLoc.location as MapLocation;
          const { lat, lng } = mapLocation;

          const value = leafletLayer.geoPosToGridValue(lat, lng);

          if(!isNaN(value)) {
            if(isNewLocation) {
              if(this.skipFlyToKey === locationKey) {
                this.skipFlyToKey = null;
              }
              else {
                mapInstance.flyTo([lat, lng], mapInstance.getZoom(), {
                  animate: true,
                  duration: 0.75
                });
              }
            }

            const cellBounds = leafletLayer.getCellBoundsFromGeoPos(L.latLng(lat, lng));
            if(cellBounds) {
              currentHighlight = L.rectangle(cellBounds, {
                fillColor: "black",
                weight: 3,
                opacity: 1,
                color: "black",
                fillOpacity: 0.2,
                interactive: false
              }).addTo(mapInstance);
            }

            const displayValue = this.formatWithUnit(
              Number.isInteger(value) ? value : value.toFixed(2)
            );

            let popupContent = `
              <b>Value:</b> ${displayValue}<br>
              <small style="color: #666;">Lat: ${lat.toFixed(4)}, Lng: ${lng.toFixed(4)}</small>
            `;
            let popupContainer = this.createPopupContainer(popupContent);

            if(this.activeLocationPopup && mapInstance.hasLayer(this.activeLocationPopup)) {
              this.activeLocationPopup
                .setLatLng([lat, lng])
                .setContent(popupContainer);
            }
            else {
              this.activeLocationPopup = L.popup({ autoPan: false })
                .setLatLng([lat, lng])
                .setContent(popupContainer)
                .openOn(mapInstance);
            }
          }
          else {
            if(this.activeLocationPopup) {
              this.isUpdatingLayers = true;
              mapInstance.closePopup(this.activeLocationPopup);
              this.isUpdatingLayers = false;
            }
          }
        }
      }, { injector: this.injector });
    });

    let cleanupEvent = () => {
      isLayerCleanedUp = true;
      mapInstance.off('click', onMapClick);
      mapInstance.off('popupclose', onPopupClose);
      clearHighlight();
      if(opacityEffect) opacityEffect.destroy();
      if(selectionEffect) selectionEffect.destroy();
    };

    const updateColorScale = (nextScale: ColorScale) => {
      leafletLayer.setColorScale(nextScale);
    };

    return {
      cleanupEvent,
      leafletLayer: leafletLayer as L.Layer,
      updateColorScale
    };
  }


  private handleStationLayer(data: HCDPStationDataManager, colorScale: ColorScale, mapInstance: L.Map) {
    const stations: StationData[] = data.filteredStations();
    const stationGroup = L.featureGroup();

    const stationLookup = new Map<string, StationData>();
    const markerEntries: { marker: L.CircleMarker; station: StationData }[] = [];

    const pivotZoom = 10;
    const weightToRadiusFactor = 0.4;
    const pivotRadius = 7;

    const computeMarkerSizing = () => {
      let radius = pivotRadius;
      let zoom = mapInstance.getZoom();
      if(zoom < pivotZoom) {
        let scale = mapInstance.getZoomScale(zoom, pivotZoom);
        radius = pivotRadius * scale;
      }
      let weight = radius * weightToRadiusFactor;
      return { radius, weight };
    };

    stations.forEach((station: StationData) => {
      const markerColor = colorScale!.getColor(station.value).hex();
      const { radius, weight } = computeMarkerSizing();
      const { metadata } = station;
      const { lat, lng, skn } = metadata;
      const marker = L.circleMarker([lat, lng], {
        pane: 'stationPane',
        radius,
        fillColor: markerColor,
        color: '#000',
        weight,
        opacity: 1,
        fillOpacity: 1
      });

      // Map -> App synchronization
      marker.on('click', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        const key = this.getLocationKey({ type: "station", location: metadata })!;
        this.panAndSelectLocation(mapInstance, metadata.lat, metadata.lng, "station", metadata, key);
      });

      markerEntries.push({ marker, station });
      stationLookup.set(skn, station);
      stationGroup.addLayer(marker);
    });

    let leafletLayer = stationGroup;

    const onZoomEnd = () => {
      const { radius, weight } = computeMarkerSizing();
      stationGroup.eachLayer((layer: any) => {
        if(layer.setRadius) {
          layer.setRadius(radius);
          layer.setStyle({ weight });
        }
      });
    };

    mapInstance.on("zoomend", onZoomEnd);

    // App -> Map synchronization
    let selectionEffect: EffectRef;
    untracked(() => {
      selectionEffect = effect(() => {
        const selectedLoc = this.typedDataset().locationManager.location();
        const locationKey = this.getLocationKey(selectedLoc);
        const isNewLocation = locationKey !== this.lastSelectedLocationKey;

        if(!selectedLoc) {
          this.lastSelectedLocationKey = null;
          this.isPopupOpen = false;
          mapInstance.closePopup();
          return;
        }

        if(selectedLoc.type === "station") {
          if(isNewLocation) {
            this.lastSelectedLocationKey = locationKey;
            this.isPopupOpen = true;
          }

          if(!this.isPopupOpen) {
            return;
          }

          const stationMetadata = selectedLoc.location;
          const station = stationLookup.get(stationMetadata.skn);

          if(station) {
            if(isNewLocation) {
              if(this.skipFlyToKey === locationKey) {
                this.skipFlyToKey = null;
              }
              else {
                mapInstance.flyTo(
                  [stationMetadata.lat, stationMetadata.lng],
                  mapInstance.getZoom(),
                  {
                    animate: true,
                    duration: 0.75
                  }
                );
              }
            }

            const { name, skn, lat, lng } = station.metadata;
            const displayValue = this.formatWithUnit(station.value.toFixed(2));
            const popupContent = `<b>${name || 'Station ' + skn}</b><br/>SKN: ${skn}<br/>Value: ${displayValue}`;
            let popupContainer = this.createPopupContainer(popupContent);

            if(this.activeLocationPopup && mapInstance.hasLayer(this.activeLocationPopup)) {
              this.activeLocationPopup
                .setLatLng([lat, lng])
                .setContent(popupContainer);
            }
            else {
              this.activeLocationPopup = L.popup({ autoPan: false, offset: [0, -5] })
                .setLatLng([lat, lng])
                .setContent(popupContainer)
                .openOn(mapInstance);
            }
          }
          else if(this.activeLocationPopup) {
            this.isUpdatingLayers = true;
            mapInstance.closePopup(this.activeLocationPopup);
            this.isUpdatingLayers = false;
          }
        }
      }, { injector: this.injector });
    });

    let cleanupEvent = () => {
      mapInstance.off("zoomend", onZoomEnd);
      if(selectionEffect) {
        selectionEffect.destroy();
      }
    };

    const updateColorScale = (nextScale: ColorScale) => {
      for(const { marker, station } of markerEntries) {
        marker.setStyle({ fillColor: nextScale.getColor(station.value).hex() });
      }
    };

    return {
      cleanupEvent,
      leafletLayer: leafletLayer as L.Layer,
      updateColorScale
    };
  }


  private handleDatasetStreams(mapInstance: L.Map, datasetLayerGroup: L.LayerGroup, isCancelled: () => boolean): EffectRef[] {
    return untracked(() => {
      const dataset = this.typedDataset();
      const dataStreamsManager = dataset.dataStreams;
      if(isCancelled()) return [];

      const { layers } = dataset.mapState;
      this.mapOpacity.set(dataset.mapState.opacity);

      const createdEffects: EffectRef[] = [];

      for(let layer of layers) {
        const layerEffectRef = this.handleDataLayer(dataStreamsManager, layer, mapInstance, datasetLayerGroup);
        createdEffects.push(layerEffectRef);
      }

      return createdEffects;
    });
  }


  createPopupContainer(content: string) {
    const popupContainer = document.createElement('div');

    if(this.dataset().type === "timeseries") {
      content += `
        <hr>
        <a href="javascript:void(0);" class="timeseries-link">
          View Timeseries
        </a>
      `;
    }

    popupContainer.innerHTML = content;

    const linkElement = popupContainer.querySelector('.timeseries-link');
    if(linkElement) {
      linkElement.addEventListener('click', (e) => {
        e.preventDefault();
        this.tabManager().tab = "charts";
      });
    }

    return popupContainer;
  }
}