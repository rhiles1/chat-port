import { Component } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, RouterOutlet, withInMemoryScrolling } from '@angular/router';

@Component({ selector: 'mp-shell', imports: [RouterOutlet], template: '<router-outlet />' })
class Shell {}

bootstrapApplication(Shell, {
  providers: [provideRouter([
    { path: 'info', title: 'Inside ModelPort · Tech stack', loadComponent: () => import('./app/info').then(m => m.Info) },
    { path: '', title: 'ModelPort · Local chat', loadComponent: () => import('./app/app').then(m => m.App) },
    { path: '**', redirectTo: '' }
  ], withInMemoryScrolling({ scrollPositionRestoration: 'enabled' }))]
});
