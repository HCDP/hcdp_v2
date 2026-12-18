import { inject, Service } from '@angular/core';
import { Configuration } from '../configuration/configuration';
import { HttpHeaders, HttpClient, HttpResponse, HttpEvent, HttpErrorResponse } from "@angular/common/http";
import { Observable, retry, Subscriber, throwError, timer } from "rxjs";
import { Params } from '@angular/router';

@Service()
export class ApiHandler {
  private http = inject(HttpClient);

  private readonly API_ID = "hcdp_api";
  private url: string;

  configManager = inject(Configuration);
  header: HttpHeaders;

  constructor() {
    const {token, url} = this.configManager.api(this.API_ID);
    this.header = new HttpHeaders()
      .set("Authorization", `Bearer ${token}`);
    // remove trailing slashes
    this.url = url.replace(/\/+$/, '');
  }

  private buildUrl(endpoint: string): string {
    // remove leading slashes from the endpoint
    const path = endpoint.replace(/^\/+/, '');
    return `${this.url}/${path}`;
  }

  private retryDelay(error: any, retryCount: number) {
    if(error instanceof HttpErrorResponse) {
      const status = error.status;
      if(status >= 400 && status < 500 && status !== 408 && status !== 429) {
        return throwError(() => error);
      }
    }
    return timer(Math.min(500 * Math.pow(2, retryCount - 1), 4000));
  }


  public get<T>(endpoint: string, options: HttpOptions & { observe: 'events' }): Observable<HttpEvent<T>>;
  public get<T>(endpoint: string, options: HttpOptions & { observe: 'response' }): Observable<HttpResponse<T>>;
  public get<T>(endpoint: string, options?: HttpOptions): Observable<T>;
  public get<T>(endpoint: string, options: HttpOptions = {}) {
    // clone to prevent modifying callers options object
    let updatedOptions = { ...options };
    let mergedHeaders = this.header;
    if(options.headers) {
      for(let key of options.headers.keys()) {
        let values = options.headers.getAll(key);
        if(values) {
          mergedHeaders = mergedHeaders.set(key, values);
        }
      }
    }
    updatedOptions.headers = mergedHeaders;

    let request: Observable<any> = this.http.get<T>(this.buildUrl(endpoint), updatedOptions as any).pipe(
      retry({
        count: 3,
        delay: (error, retryCount) => this.retryDelay(error, retryCount)
      })
    );

    if(options.abortSignal) {
      const innerRequest = request; 

      request = new Observable<T>((subscriber: Subscriber<T>) => {
        if(options.abortSignal!.aborted) {
          subscriber.error(new DOMException('Aborted', 'AbortError'));
          return;
        }

        const abortListener = () => subscriber.error(new DOMException('Aborted', 'AbortError'));
        options.abortSignal!.addEventListener('abort', abortListener, { once: true });

        const subscription = innerRequest.subscribe(subscriber);

        subscription.add(() => {
          options.abortSignal!.removeEventListener('abort', abortListener);
        });

        return subscription;
      });
    }

    return request;
  }


  public post<T>(endpoint: string, body: any, options: HttpOptions & { observe: 'events' }): Observable<HttpEvent<T>>;
  public post<T>(endpoint: string, body: any, options: HttpOptions & { observe: 'response' }): Observable<HttpResponse<T>>;
  public post<T>(endpoint: string, body: any, options?: HttpOptions): Observable<T>;
  public post<T>(endpoint: string, body: any | null, options: HttpOptions = {}) {
    // clone to prevent modifying callers options object
    let updatedOptions = { ...options };
    let mergedHeaders = this.header;
    if(options.headers) {
      for(let key of options.headers.keys()) {
        let values = options.headers.getAll(key);
        if(values) {
          mergedHeaders = mergedHeaders.set(key, values);
        }
      }
    }
    updatedOptions.headers = mergedHeaders;

    let request: Observable<any> = this.http.get<T>(this.buildUrl(endpoint), updatedOptions as any).pipe(
      retry({
        count: 3,
        delay: (error, retryCount) => this.retryDelay(error, retryCount)
      })
    );

    if(options.abortSignal) {
      const innerRequest = request;

      request = new Observable<T>((subscriber: Subscriber<T>) => {
        if(options.abortSignal!.aborted) {
          subscriber.error(new DOMException("Aborted", "AbortError"));
          return;
        }

        const abortListener = () => subscriber.error(new DOMException("Aborted", "AbortError"));
        options.abortSignal!.addEventListener("abort", abortListener, { once: true });

        const subscription = innerRequest.subscribe(subscriber);

        subscription.add(() => {
          options.abortSignal!.removeEventListener("abort", abortListener);
        });

        return subscription;
      });
    }

    return request;
  }
}


export interface APISource {
  endpoint: string,
  params?: Params
  options?: HttpOptions
}

export interface HttpOptions {
  params?: Params
  headers?: HttpHeaders;
  observe?: "body" | "events" | "response";
  reportProgress?: boolean;
  responseType?: "arraybuffer" | "blob" | "json" | "text";
  abortSignal?: AbortSignal;
}