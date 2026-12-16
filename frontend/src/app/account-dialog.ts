import { afterNextRender, Component, ElementRef, inject, Injector, OnDestroy, output, signal, viewChild } from '@angular/core';
import {
  LucideArrowLeft, LucideChevronRight, LucideLogOut, LucideMail, LucideMonitor,
  LucideMoon, LucideShieldCheck, LucideSun, LucideUpload, LucideX
} from '@lucide/angular';
import { Workspace } from './account';
import { Account, Bootstrap, ChatError, isHosted, SessionExpired } from './stream';

type Step = 'email' | 'code' | 'profile' | 'import';

@Component({
  selector: 'mp-account-dialog',
  imports: [LucideArrowLeft, LucideChevronRight, LucideLogOut, LucideMail, LucideMonitor,
    LucideMoon, LucideShieldCheck, LucideSun, LucideUpload, LucideX],
  templateUrl: './account-dialog.html',
  styleUrl: './account-dialog.scss'
})
export class AccountDialog implements OnDestroy {
  readonly history = inject(Workspace);
  readonly hosted = isHosted();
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
  readonly cooldown = signal(0);
  private timer?: number;
  private readonly ref = viewChild.required<ElementRef<HTMLDialogElement>>('panel');
  private readonly injector = inject(Injector);

  ngOnDestroy(): void { window.clearInterval(this.timer); }

  isOpen(): boolean { return this.ref().nativeElement.open; }

  open(): void {
    const account = this.history.account();
    this.name.set(account?.displayName ?? '');
    this.theme.set(account?.theme ?? 'system');
    this.email.set('');
    this.show(account ? 'profile' : 'email');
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

  access(): void { void this.perform(async () => this.complete(await this.history.access())); }
  logout(includeAccess = false): void {
    void this.perform(async () => {
      this.complete(await this.history.logout());
      if (includeAccess && this.hosted) location.assign('/cdn-cgi/access/logout');
    });
  }

  requestCode(): void {
    void this.perform(async () => {
      await this.history.requestCode(this.email().trim());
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
    if (this.step() === 'email') return this.requestCode();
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
