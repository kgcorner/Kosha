import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-not-found',
  imports: [RouterLink],
  template: `
    <section class="card state">
      <p class="state__title">Page not found</p>
      <p class="state__message">
        There’s no page at this address. It may have moved, or the link may be wrong.
      </p>
      <a class="btn btn--primary" routerLink="/leaderboard">Go to the leaderboard</a>
    </section>
  `,
})
export class NotFound {}
