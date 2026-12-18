import { TestBed } from '@angular/core/testing';
import { MapScaleExpose } from './map-scale-expose';

describe('MapScaleExpose', () => {
  let service: MapScaleExpose;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(MapScaleExpose);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
