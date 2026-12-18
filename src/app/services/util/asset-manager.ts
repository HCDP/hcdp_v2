import { inject, Service } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { environment } from '../../../environments/environment';

@Service()
export class AssetManager {
  private domSanitizer = inject(DomSanitizer);

  private assetBase: string;

  constructor() {
    this.assetBase = `${environment.assetBaseUrl}assets/`;
  }

  getAssetURL(asset: string): string {
    let cleanAsset = asset.replace(/^\//, "");
    let url = `${this.assetBase}${cleanAsset}`;
    return url;
  }

  getTrustedResourceURL(asset: string): SafeResourceUrl {
    let url = this.getAssetURL(asset);
    return this.domSanitizer.bypassSecurityTrustResourceUrl(url);
  }
}
