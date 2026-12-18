import { Component, computed, inject } from '@angular/core';
import { TabBase } from '../tab-base/tab-base';
import { HCDPVisSubtypes } from '../../../models/datasets/dataset';
import { DomSanitizer } from '@angular/platform-browser';
import { MatCardModule } from '@angular/material/card';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { ParseDetailBlockPipe } from "../../../pipes/parse-detail-block-pipe";

@Component({
  selector: 'app-details',
  imports: [MatCardModule, MatProgressSpinnerModule, ParseDetailBlockPipe],
  templateUrl: './details.html',
  styleUrl: './details.scss',
})
export class Details extends TabBase {
  private sanitizer = inject(DomSanitizer);

  typedDataset = computed(() => {
    return this.dataset() as HCDPVisSubtypes;
  });

  dsLabel = computed(() => {
    return this.dataset().label;
  });

  dsDescription = computed(() => {
    return this.dataset().description;
  });

  isExperimental = computed(() => {
    return !!this.typedDataset().warnings?.experimental;
  });

  usageWarning = computed(() => {
    let usage = this.typedDataset().warnings?.usage;
    if(usage) {
      return this.sanitizer.bypassSecurityTrustHtml(usage);
    }
    return undefined;
  });

  detailBlocks = computed(() => {
    return this.typedDataset().detailBlocks;
  });
}
