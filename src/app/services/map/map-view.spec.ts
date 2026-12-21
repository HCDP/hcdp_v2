import { TestBed } from '@angular/core/testing';
import { MapView } from './map-view';

describe('MapView', () => {
  let service: MapView;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(MapView);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
