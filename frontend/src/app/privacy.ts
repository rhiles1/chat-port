import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideArrowRight } from '@lucide/angular';
import { darkMode } from './theme';

@Component({
  selector: 'mp-privacy',
  imports: [RouterLink, LucideArrowRight],
  templateUrl: './privacy.html',
  styleUrl: './privacy.scss'
})
export class Privacy {
  constructor() {
    document.documentElement.classList.toggle('dark', darkMode());
  }
}
