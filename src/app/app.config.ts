import { ApplicationConfig, provideBrowserGlobalErrorListeners, provideAppInitializer, inject } from '@angular/core';
import { NavigationEnd, provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { filter } from 'rxjs';
import { Configuration } from './services/configuration/configuration';
import { routes } from './app.routes';

const PARENT_ORIGIN = 'https://www.hawaii.edu/climate-data-portal';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    provideHttpClient(withXhr()),
    provideAppInitializer(() => {
      const configService = inject(Configuration);
      const router = inject(Router);

      if(typeof window !== 'undefined' && window.self !== window.top) {
        router.events
          .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
          .subscribe((event) => {
            const url = new URL(event.urlAfterRedirects, window.location.origin);

            window.parent.postMessage(
              {
                type: 'PORTAL_URL_CHANGE',
                pathname: url.pathname,
                search: url.search,
              },
              PARENT_ORIGIN
            );
          });
      }

      return configService.loadConfig();
    }),
  ],
};