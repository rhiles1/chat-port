import { afterNextRender, Component, ElementRef, inject, Injector, OnDestroy, output, signal, viewChild } from '@angular/core';
import {
  LucideArrowLeft, LucideChevronRight, LucideLogOut, LucideMonitor,
  LucideMoon, LucideSun, LucideUpload, LucideX
} from '@lucide/angular';
import { MailUnavailable, Workspace } from './account';
import { Account, Bootstrap, ChatError, SessionExpired } from './stream';
import { verifyBrowser } from './turnstile';

type Step = 'email' | 'code' | 'profile' | 'import';

@Component({
  selector: 'mp-account-dialog',
  imports: [LucideArrowLeft, LucideChevronRight, LucideLogOut, LucideMonitor,
    LucideMoon, LucideSun, LucideUpload, LucideX],
  templateUrl: './account-dialog.html',
  styleUrl: './account-dialog.scss'
})
export class AccountDialog implements OnDestroy {
  readonly history = inject(Workspace);
  readonly changed = output<Bootstrap>();
  readonly expired = output<void>();
  readonly notice = output<string>();
  readonly step = signal<Step>('email');
  readonly email = signal('');
  readonly code = signal('');
  readonly name = signal('');
  readonly theme = signal<Account['theme']>('system');
  readonly themes = ['light', 'dark', 'system'] as const;
  readonly error = signal('');
  readonly busy = signal(false);
  readonly verifying = signal(false);
  readonly cooldown = signal(0);
  private verification?: AbortController;
  private readonly challenge = viewChild.required<ElementRef<HTMLElement>>('challenge');
  private timer?: number;
  private readonly ref = viewChild.required<ElementRef<HTMLDialogElement>>('panel');
  private readonly injector = inject(Injector);

  ngOnDestroy(): void {
    this.verification?.abort();
    window.clearInterval(this.timer);
  }

  isOpen(): boolean { return this.ref().nativeElement.open; }

  open(message = ''): void {
    const account = this.history.account();
    this.name.set(account?.displayName ?? '');
    this.theme.set(account?.theme ?? 'system');
    this.email.set('');
    this.show(account ? 'profile' : 'email');
    this.error.set(message);
  }

  show(step: Step): void {
    this.step.set(step);
    this.error.set('');
    this.code.set('');
    afterNextRender(() => {
      const panel = this.ref().nativeElement;
      if (!panel.open) panel.showModal();
      panel.querySelector<HTMLElement>('[data-initial]')?.focus();
    }, { injector: this.injector });
  }

  close(): void {
    this.verification?.abort();
    if (this.isOpen()) this.ref().nativeElement.close();
    this.email.set('');
    this.code.set('');
    this.name.set('');
    this.error.set('');
  }

  private async perform(task: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await task();
    } catch (error) {
      if (error instanceof SessionExpired) {
        this.close();
        this.expired.emit();
      } else if (error instanceof MailUnavailable && this.history.googleEnabled() && this.step() === 'email') {
        this.error.set('Email is unavailable. Try again or sign in with Google.');
      } else {
        this.error.set(error instanceof ChatError ? error.message : 'Couldn’t complete this action. Please try again.');
      }
    } finally {
      this.busy.set(false);
    }
  }

  private complete(info: Bootstrap): void {
    this.close();
    this.changed.emit(info);
  }

  google(): void {
    void this.perform(async () => {
      location.assign(await this.history.google());
    });
  }

  logout(): void {
    void this.perform(async () => this.complete(await this.history.logout()));
  }

  requestCode(): void {
    void this.perform(async () => {
      const siteKey = this.history.turnstileSiteKey();
      let token: string | undefined;
      if (siteKey) {
        const controller = new AbortController();
        this.verification = controller;
        this.verifying.set(true);
        try {
          const element = this.challenge().nativeElement;
          token = await verifyBrowser(element, siteKey, controller.signal, 'email');
          if (controller.signal.aborted) return;
        } catch (error) {
          if (controller.signal.aborted) return;
          throw error;
        } finally {
          this.verification = undefined;
          this.verifying.set(false);
        }
      }
      await this.history.requestCode(this.email().trim(), token);
      this.show('code');
      this.cooldown.set(60);
      window.clearInterval(this.timer);
      this.timer = window.setInterval(() => {
        this.cooldown.update(n => n - 1);
        if (!this.cooldown()) window.clearInterval(this.timer);
      }, 1000);
    });
  }

  submit(): void {
    if (this.step() === 'email') {
      if (this.history.authEnabled() && this.email().trim()) this.requestCode();
      return;
    }
    void this.perform(async () => {
      switch (this.step()) {
        case 'code':
          this.complete(await this.history.verify(this.email().trim(), this.code()));
          break;
        case 'profile':
          this.complete(await this.history.settings(this.name().trim(), this.theme()));
          break;
        case 'import': {
          const count = await this.history.importGuest();
          this.close();
          this.notice.emit(count ? (count === 1 ? 'Copied 1 chat' : 'Copied ' + count + ' chats')
            : 'No new guest chats to copy.');
          break;
        }
      }
    });
  }
}
