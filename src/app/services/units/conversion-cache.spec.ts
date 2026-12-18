import { TestBed } from '@angular/core/testing';
import { ConversionCache } from './conversion-cache';

describe('ConversionCache', () => {
  let service: ConversionCache;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(ConversionCache);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
