import { Component, input, signal, computed, ChangeDetectionStrategy, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatChipsModule } from '@angular/material/chips';
import { MatCardModule } from '@angular/material/card';
import { MatDividerModule } from '@angular/material/divider';
import { MatTooltipModule } from '@angular/material/tooltip';
import { HCDPStationDataManager, StationDataField, StationFilter } from '../../../models/datasets/stations';
import { StationFormatHelper } from '../../../services/stations/station-format-helper';
import { MapView } from '../../../services/map/map-view';
import { MatCheckboxModule } from '@angular/material/checkbox';

@Component({
  selector: 'app-station-filters',
  standalone: true,
  imports: [
    FormsModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
    MatIconModule,
    MatSlideToggleModule,
    MatChipsModule,
    MatCardModule,
    MatDividerModule,
    MatTooltipModule,
    MatCheckboxModule
  ],
  templateUrl: './station-filters.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './station-filters.scss',
})
export class StationFilters {
  private formatHelper = inject(StationFormatHelper);
  private mapView = inject(MapView);

  manager = input.required<HCDPStationDataManager>();

  // --- FORM STATE ---
  selectedField = signal<StationDataField | null>(null);
  selectedStringValues = signal<string[]>([]);
  dropdownSearch = signal<string>(""); 
  rangeMin = signal<number | null>(null);
  rangeMax = signal<number | null>(null);
  negateInput = signal<boolean>(false);

  // --- COMPUTED ---

  isViewportFilterActive = computed(() => {
    return this.manager().viewportFilter !== null;
  });

  availableFields = computed(() => {
    const dataMap = this.manager().stationData;
    const allFields = new Set<StationDataField>();

    for(let skn in dataMap) {
      let station = dataMap[skn];
      for(let field of station.fields) {
        allFields.add(field)
      }
    }

    return Array.from(allFields).map((field: StationDataField) => ({
      value: field,
      label: this.formatHelper.getLabel(field)
    })).sort((a, b) => a.label.localeCompare(b.label));
  });

  fieldMetadata = computed(() => {
    const field = this.selectedField();
    if (!field) return null;

    const dataMap = this.manager().stationData;
    let type: "string" | "number" = "string";
    const uniqueStringValues = new Set<string>();
    
    // Track absolute min and max for numbers
    let absMin = Infinity;
    let absMax = -Infinity;

    for(const station of Object.values(dataMap)) {
      const value = station.getField(field) ?? undefined;
      if(value !== undefined) {
        type = typeof value === "number" ? "number" : "string";
        
        if(type === "string") {
          uniqueStringValues.add(value as string);
        }
        else if(type === "number") {
          const numVal = value as number;
          if(numVal < absMin) absMin = numVal;
          if(numVal > absMax) absMax = numVal;
        }
      }
    }

    // Fallback just in case a numeric field has no data at all
    if(absMin === Infinity) absMin = 0;
    if(absMax === -Infinity) absMax = 0;

    const availableValues = Array.from(uniqueStringValues).map(v => ({
      raw: v,
      formatted: this.formatHelper.getFormattedValue(field, v) as string
    })).sort((a, b) => a.formatted.localeCompare(b.formatted));

    return { type, availableValues, absMin, absMax };
  });

  filteredDropdownValues = computed(() => {
    const meta = this.fieldMetadata();
    if(!meta || meta.type !== 'string') return [];

    const search = this.dropdownSearch().toLowerCase().trim();
    if(!search) return meta.availableValues;

    return meta.availableValues.filter(val => 
      val.formatted.toLowerCase().includes(search)
    );
  });

  isFormValid = computed(() => {
    const meta = this.fieldMetadata();
    if(!meta) return false;

    if(meta.type === "string") {
      return this.selectedStringValues().length > 0;
    }
    else {
      return this.rangeMin() !== null && 
             this.rangeMax() !== null && 
             this.rangeMin()! <= this.rangeMax()!;
    }
  });

  // --- METHODS ---

  onViewportFilterChange(checked: boolean) {
    if(checked) {
      this.manager().setViewportFilter(this.mapView.bounds);
    }
    else {
      this.manager().removeViewportFilter();
    }
  }

  onFieldChange() {
    this.selectedStringValues.set([]);
    this.dropdownSearch.set('');
  }

  addFilter() {
    const field = this.selectedField();
    const meta = this.fieldMetadata();
    if(!field || !meta || !this.isFormValid()) return;

    if(meta.type === 'string') {
      this.manager().addFilter(field, 'value', this.selectedStringValues(), this.negateInput());
    }
    else {
      this.manager().addFilter(field, 'range', [this.rangeMin()!, this.rangeMax()!], this.negateInput());
    }

    this.resetForm();
  }

  removeFilter(filter: StationFilter) {
    this.manager().removeFilter(filter);
  }

  private resetForm() {
    this.selectedField.set(null);
    this.selectedStringValues.set([]);
    this.dropdownSearch.set('');
    this.rangeMin.set(null);
    this.rangeMax.set(null);
    this.negateInput.set(false);
  }

  getFilterDisplayText(filter: StationFilter): string {
    const fieldLabel = this.formatHelper.getLabel(filter.field) || filter.field;
    const prefix = filter.negate ? 'NOT ' : '';

    if(filter.type === "value") {
      const formattedVals = (filter.values as string[]).map(v => this.formatHelper.getFormattedValue(filter.field, v));
      return `${fieldLabel} ${prefix}in (${formattedVals.join(', ')})`;
    }
    else {
      return `${fieldLabel} ${prefix}between ${filter.values[0]} and ${filter.values[1]}`;
    }
  }

  validateNumericRange(inputType: 'min' | 'max') {
    const meta = this.fieldMetadata();
    if(!meta || meta.type !== 'number') return;

    const currentMin = this.rangeMin();
    const currentMax = this.rangeMax();

    if(inputType === 'min' && currentMin !== null) {
      if(currentMin < meta.absMin) {
        this.rangeMin.set(meta.absMin);
      }
      else if (currentMax !== null && currentMin > currentMax) {
        this.rangeMin.set(currentMax); // Snap to the user's Max
      }
      else if (currentMin > meta.absMax) {
        this.rangeMin.set(meta.absMax); // Snap to the absolute Max
      }
    }

    if(inputType === 'max' && currentMax !== null) {
      if(currentMax > meta.absMax) {
        this.rangeMax.set(meta.absMax);
      }
      else if (currentMin !== null && currentMax < currentMin) {
        this.rangeMax.set(currentMin); // Snap to the user's Min
      }
      else if (currentMax < meta.absMin) {
        this.rangeMax.set(meta.absMin); // Snap to the absolute Min
      }
    }
  }
}