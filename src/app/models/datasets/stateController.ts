import { effect, inject, Injector, linkedSignal, signal, Signal, untracked, WritableSignal } from "@angular/core";
import { AnyOptionControlData, ControlType, DataOptions, ListControlValue, OptionControlData, UnitDetails } from "./recipe";
import { DateTime } from "luxon";
import { UrlStateManager } from "../../services/state/url-state-manager";
import { Params } from "@angular/router";
import { UnitHandler } from "./units";


export class DataStateController {
  private urlState = inject(UrlStateManager);
  private injector: Injector = inject(Injector);

  private _controlData: Map<string, AnyOptionStateController>;
  private _active: Signal<boolean>;
  private _unitHandler: UnitHandler;
  private _urlSynced = signal(false);

  constructor(active: Signal<boolean>, definition: DataOptions, unitHandler: UnitHandler) {
    let { defaults, controls } = definition;
    let defaultState = { ...defaults };
    let controlList = [...controls];

    if(!controlList.some(control => control.type === "units")) {
      let unitControl: OptionControlData<"units"> = {
        id: "units",
        label: "Units",
        description: "The units data is represented in.",
        type: "units",
        values: unitHandler.units
      };
      controlList.push(unitControl);
    }

    this._active = active;
    this._unitHandler = unitHandler;
    this._controlData = new Map<string, AnyOptionStateController>();

    this.initControls(controlList, defaultState);
    this.handleUrlChanges(controlList);
    this.registerControlListeners();
  }


  //////////////////////////////////////////////////////////////
  ////////////////// Initialize Control Data ///////////////////
  //////////////////////////////////////////////////////////////

  private initControl(control: AnyOptionControlData, urlParams: Params, defaultState: Record<string, string>, updateParams: Params) {
    const { id, type } = control;

    const urlValue = urlParams[id];
    const defaultValue = defaultState[id];

    let controller: AnyOptionStateController;
    switch(type) {
      case "units": {
        controller = new UnitStateController(control, this._unitHandler, this.injector, urlValue, defaultValue, updateParams);
        break;
      }
      case "list": {
        controller = new ListStateController(control, urlValue, defaultValue, updateParams);
        break;
      }
      case "date": {
        controller = new DateStateController(control, urlValue, defaultValue, updateParams);
        break;
      }
    }

    this._controlData.set(id, controller);
  }

  private initControls(controlData: AnyOptionControlData[], defaultState: Record<string, string>) {
    const guarded = this.triggerGuard();
    // initialize local state from current URL params immediately so streams load with explicit URL values,
    // but do not mutate the router URL while guarded.
    const urlParams = this.urlState.params();
    const updateParams: Params = {};

    for(let control of controlData) {
      this.initControl(control, urlParams, defaultState, updateParams);
    }

    if(!guarded) {
      this._urlSynced.set(true);
      if(Object.keys(updateParams).length > 0) {
        this.urlState.updateParams(updateParams);
      }
    }
  }

  private registerControlListeners() {
    for(let controller of this._controlData.values()) {
      this.handleControlChanges(controller);
    }
  }


  //////////////////////////////////////////////////////////////
  //////////////////// Update Control Data /////////////////////
  //////////////////////////////////////////////////////////////

  private updateControls(controlData: AnyOptionControlData[], urlParams: Params) {
    let updateParams: Params = {};
    for(let control of controlData) {
      let { id } = control;
      let urlValue: string | undefined = urlParams[id];

      const controller = this._controlData.get(id)!;

      if(urlValue === undefined) {
        updateParams[id] = controller.state.stringValue;
      }
      else {
        controller.updateControl(urlValue, updateParams);
      }
    }
    // guarded in caller
    if(Object.keys(updateParams).length > 0) {
      this.urlState.updateParams(updateParams);
    }
  }


  //////////////////////////////////////////////////////////////
  /////////////////// State Trigger Handlers ///////////////////
  //////////////////////////////////////////////////////////////

  // URL -> Controls trigger (registered before Controls -> URL)
  private handleUrlChanges(controlData: AnyOptionControlData[]) {
    effect(() => {
      if(this.triggerGuard()) {
        this._urlSynced.set(false);
        return;
      }

      const urlParams = this.urlState.params();
      untracked(() => {
        this.updateControls(controlData, urlParams);
        this._urlSynced.set(true);
      });
    }, { injector: this.injector });
  }

  // Controls -> URL trigger
  private handleControlChanges(controller: AnyOptionStateController) {
    const { id } = controller.state;
    effect(() => {
      // Read stringValue unconditionally so Angular stays subscribed to control changes
      let stringVal: string = controller.state.stringValue;
      if(this.triggerGuard() || !this._urlSynced()) return;

      untracked(() => {
        let urlParams = this.urlState.params();
        if(urlParams[id] !== stringVal) {
          this.urlState.updateParams({ [id]: stringVal });
        }
      });
    }, { injector: this.injector });
  }


  //////////////////////////////////////////////////////////////
  //////////////////////////// Util ////////////////////////////
  //////////////////////////////////////////////////////////////

  private triggerGuard() {
    const urlPaths = this.urlState.paths();
    const active = this._active();
    let guard = false;
    // Pause updates if inactive or not in visualize view
    if(!active || urlPaths["view"] !== "visualize") {
      guard = true;
    }
    return guard;
  }


  //////////////////////////////////////////////////////////////
  ////////////////////// Public Accessors //////////////////////
  //////////////////////////////////////////////////////////////

  public get controlIDs() {
    return [...this._controlData.keys()];
  }

  public getControls() {
    return [...this._controlData.values()].map(c => c.state);
  }

  public getControl(id: string) {
    return this._controlData.get(id)?.state;
  }
}


export class OptionState<T extends ControlType> {
  private _getStringValue: () => string;
  private _controlData: OptionControlData<T>;
  private _value: WritableSignal<ControlValueTypeMap[T]>;

  constructor(controlData: OptionControlData<T>, value: WritableSignal<ControlValueTypeMap[T]>, getStringValue: () => string) {
    this._controlData = controlData;
    this._value = value;
    this._getStringValue = getStringValue;
  }

  get stringValue(): string {
    return this._getStringValue();
  }

  get id() {
    return this._controlData.id;
  }

  get label() {
    return this._controlData.label;
  }

  get description() {
    return this._controlData.description;
  }

  get value() {
    return this._value;
  }

  get type() {
    return this._controlData.type;
  }

  get values() {
    return this._controlData.values;
  }
}


interface ControlValueTypeMap {
  units: UnitDetails;
  list: ListControlValue;
  date: DateTime;
}

type AnyOptionStateController = {
  [K in ControlType]: OptionStateController<K>
}[ControlType];


abstract class OptionStateController<T extends ControlType> {
  protected _state: OptionState<T>;
  protected _value: WritableSignal<ControlValueTypeMap[T]>;
  protected _controlData: OptionControlData<T>;

  constructor(controlData: OptionControlData<T>, _urlValue: string | undefined, _defaultValue: string | undefined, _updateParams: Params) {
    this._controlData = controlData;
  }

  protected abstract initControl(urlValue: string | undefined, defaultValue: string | undefined, updateParams: Params): void;
  abstract updateControl(urlValue: string, updateParams: Params): void;
  protected abstract getStringValue(): string;

  abstract get type(): T;

  get state() {
    return this._state;
  }
}


class UnitStateController extends OptionStateController<"units"> {
  private _unitHandler: UnitHandler;

  constructor(
    controlData: OptionControlData<"units">,
    unitHandler: UnitHandler,
    injector: Injector,
    urlValue: string | undefined,
    defaultValue: string | undefined,
    updateParams: Params
  ) {
    super(controlData, urlValue, defaultValue, updateParams);
    this._unitHandler = unitHandler;

    this.initControl(urlValue, defaultValue, updateParams);
    this._state = new OptionState<"units">(controlData, this._value, this.getStringValue.bind(this));

    // Propagate direct UI signal writes (optionState.value.set) back to UnitHandler
    effect(() => {
      let selectedUnit = this._value();
      untracked(() => {
        this._unitHandler.setUnitById(selectedUnit.id);
      });
    }, { injector });
  }

  get type(): "units" {
    return "units";
  }

  protected initControl(urlValue: string | undefined, _defaultValue: string | undefined, updateParams: Params) {
    let setURL = true;
    let { id } = this._controlData;

    if(urlValue !== undefined && this._unitHandler.getUnitById(urlValue) !== undefined) {
      this._unitHandler.setUnitById(urlValue);
      setURL = false;
    }

    const initialValue = this._unitHandler.unit();
    if(setURL) {
      updateParams[id] = initialValue.id;
    }

    this._value = linkedSignal(() => this._unitHandler.unit());
  }

  updateControl(urlValue: string, updateParams: Params) {
    let { id } = this._controlData;
    const currentUnit = this._unitHandler.unit();

    if(currentUnit.id !== urlValue) {
      let updated = this._unitHandler.setUnitById(urlValue);
      if(!updated) {
        updateParams[id] = currentUnit.id;
      }
    }
  }

  protected getStringValue() {
    return this._value().id;
  }
}


class ListStateController extends OptionStateController<"list"> {

  constructor(controlData: OptionControlData<"list">, urlValue: string | undefined, defaultValue: string | undefined, updateParams: Params) {
    super(controlData, urlValue, defaultValue, updateParams);

    this.initControl(urlValue, defaultValue, updateParams);
    this._state = new OptionState<"list">(controlData, this._value, this.getStringValue.bind(this));
  }

  get type(): "list" {
    return "list";
  }

  protected initControl(urlValue: string | undefined, defaultValue: string | undefined, updateParams: Params) {
    let setURL = true;
    let { id, values } = this._controlData;

    if(values.length === 0) {
      throw new Error(`Invalid data: Control ${id} was initialized with an empty values array.`);
    }

    let initialValueId = defaultValue;

    // if the url has a value for this control and it is valid, initialize to the url value
    if(urlValue !== undefined && values.some(v => v.id === urlValue)) {
      initialValueId = urlValue;
      // the url is already set, does not need to be updated
      setURL = false;
    }

    const initialValue = values.find(v => v.id === initialValueId) ?? values[0];
    // if url param for this control is not loaded or invalid add it to updateParams
    if(setURL) {
      updateParams[id] = initialValue.id;
    }

    this._value = signal(initialValue);
  }

  updateControl(urlValue: string, updateParams: Params) {
    let { id, values } = this._controlData;

    let newValue: ListControlValue | undefined;
    const currentControlValue = this._value();
    // if the current control string is already equivalent to the url value, skip
    if(currentControlValue.id !== urlValue) {
      newValue = values.find(v => v.id === urlValue);
      if(newValue === undefined) {
        updateParams[id] = currentControlValue.id;
      }
    }
    if(newValue) {
      this._value.set(newValue);
    }
  }

  protected getStringValue() {
    return this._value().id;
  }
}


class DateStateController extends OptionStateController<"date"> {

  constructor(controlData: OptionControlData<"date">, urlValue: string | undefined, defaultValue: string | undefined, updateParams: Params) {
    super(controlData, urlValue, defaultValue, updateParams);

    this.initControl(urlValue, defaultValue, updateParams);
    this._state = new OptionState<"date">(controlData, this._value, this.getStringValue.bind(this));
  }

  get type(): "date" {
    return "date";
  }

  protected initControl(urlValue: string | undefined, defaultValue: string | undefined, updateParams: Params) {
    let setURL = true;
    let { id, values } = this._controlData;
    let setDefault = true;
    // default to end date if not specified
    let initialDate: DateTime = values.end;
    // if a value is provided in the URL parse and validate value
    if(urlValue) {
      let urlDate = values.parseDate(urlValue);
      // check if url date is valid
      if(urlDate.isValid) {
        // url provided valid date, do not set default
        setDefault = false;
        // correct date to timeseries and set initial date
        initialDate = values.checkDate(urlDate);
        // if corrected date is equal to the url date URL is already fine
        if(urlDate.equals(initialDate)) {
          setURL = false;
        }
      }
    }
    // if set default flag is set, attempt to use default if provided
    if(setDefault && defaultValue) {
      let defaultDate = values.parseDate(defaultValue);
      // check if default date is valid
      if(defaultDate.isValid) {
        // correct date to timeseries data
        initialDate = values.checkDate(defaultDate);
      }
    }
    // if url value not provided or needs to be corrected, set update
    if(setURL) {
      // use period formatted date
      const formattedDate = values.formatDate(initialDate);
      updateParams[id] = formattedDate;
    }

    this._value = signal(initialDate);
  }

  updateControl(urlValue: string, updateParams: Params) {
    let { id, values } = this._controlData;

    const urlDate = values.parseDate(urlValue);
    const currentDate = this._value();

    // check if url date is valid
    if(urlDate.isValid) {
      const correctedDate = values.checkDate(urlDate);
      // if the corrected date is different than the provided url date, update in URL
      if(!urlDate.equals(correctedDate)) {
        // default formatting to period formatting
        const formattedDate = values.formatDate(correctedDate);
        updateParams[id] = formattedDate;
      }
      // if the current date is not equal to the corrected url date, set the control value
      if(!currentDate.equals(correctedDate)) {
        this._value.set(correctedDate);
      }
    }
    // if invalid reset url param to current date
    else {
      // default formatting to period formatting
      const formattedDate = values.formatDate(currentDate);
      updateParams[id] = formattedDate;
    }
  }

  protected getStringValue() {
    return this._controlData.values.formatDate(this._value());
  }
}