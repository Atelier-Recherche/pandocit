import { debounce, setIcon } from 'obsidian';

import { t } from '../../lang/helpers';

export type FoliateSearchView = {
  search?: (opts: { query: string }) => AsyncIterable<unknown>;
  clearSearch?: () => void;
  showAnnotation?: (a: { value: string }) => Promise<void>;
  goTo?: (target: unknown) => Promise<void>;
};

type SearchYield =
  | 'done'
  | { progress?: number; cfi?: string; subitems?: { cfi: string }[] };

function isSearchYield(v: unknown): v is Exclude<SearchYield, 'done'> {
  return !!v && typeof v === 'object';
}

export class EpubFindBar {
  private readonly parentEl: HTMLElement;
  private readonly getView: () => FoliateSearchView | null;
  private rootEl: HTMLElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private countEl: HTMLElement | null = null;
  private open = false;
  private matches: string[] = [];
  /** Query pour laquelle `matches` est valide. */
  private matchesQuery = '';
  private matchIndex = -1;
  private searchGen = 0;
  private readonly runSearchDebounced: () => void;

  constructor(opts: {
    parentEl: HTMLElement;
    getView: () => FoliateSearchView | null;
  }) {
    this.parentEl = opts.parentEl;
    this.getView = opts.getView;
    this.runSearchDebounced = debounce(() => {
      void this.runSearch(this.inputEl?.value ?? '');
    }, 250, true);
  }

  mount(): void {
    if (this.rootEl) return;
    const root = this.parentEl.createDiv({
      cls: 'pwc-epub-reader__find-bar',
      attr: { hidden: 'true' },
    });
    this.rootEl = root;

    this.inputEl = root.createEl('input', {
      cls: 'pwc-epub-reader__find-input',
      type: 'search',
      attr: {
        placeholder: t('Search in EPUB'),
        'aria-label': t('Search in EPUB'),
        autocomplete: 'off',
        spellcheck: 'false',
      },
    });
    this.inputEl.addEventListener('input', () => {
      this.runSearchDebounced();
    });
    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) void this.prevMatch();
        else void this.nextMatch();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    this.countEl = root.createSpan({
      cls: 'pwc-epub-reader__find-count',
      text: '',
    });

    this.addBtn(root, 'chevron-up', t('Previous match'), () => {
      void this.prevMatch();
    });
    this.addBtn(root, 'chevron-down', t('Next match'), () => {
      void this.nextMatch();
    });
    this.addBtn(root, 'x', t('Close search'), () => {
      this.close();
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  openBar(): void {
    this.mount();
    if (!this.rootEl) return;
    this.open = true;
    this.rootEl.removeAttribute('hidden');
    this.rootEl.addClass('is-open');
    window.requestAnimationFrame(() => {
      this.inputEl?.focus();
      this.inputEl?.select();
    });
  }

  close(): void {
    this.open = false;
    this.rootEl?.setAttribute('hidden', 'true');
    this.rootEl?.removeClass('is-open');
    this.clearResults();
  }

  toggle(): void {
    if (this.open) this.close();
    else this.openBar();
  }

  /** Vide les surlignages sans forcément fermer la barre. */
  clearResults(): void {
    this.searchGen++;
    this.matches = [];
    this.matchesQuery = '';
    this.matchIndex = -1;
    this.getView()?.clearSearch?.();
    this.syncCount();
  }

  destroy(): void {
    this.clearResults();
    this.rootEl?.remove();
    this.rootEl = null;
    this.inputEl = null;
    this.countEl = null;
    this.open = false;
  }

  /**
   * Gère Mod+F / Esc / F3 depuis le host ou l’iframe.
   * @returns true si l’événement a été consommé
   */
  handleKeydown(e: KeyboardEvent): boolean {
    if (e.isComposing || e.defaultPrevented) return false;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    if (mod && !e.altKey && key === 'f') {
      e.preventDefault();
      e.stopPropagation();
      this.openBar();
      return true;
    }

    if (!this.open) return false;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return true;
    }

    if (e.key === 'F3' || (mod && !e.altKey && key === 'g')) {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) void this.prevMatch();
      else void this.nextMatch();
      return true;
    }

    return false;
  }

  private addBtn(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: () => void
  ): HTMLElement {
    const b = parent.createEl('button', {
      cls: 'clickable-icon',
      attr: { 'aria-label': label, title: label, type: 'button' },
    });
    setIcon(b, icon);
    b.addEventListener('click', onClick);
    return b;
  }

  private syncCount(): void {
    if (!this.countEl) return;
    const total = this.matches.length;
    if (!this.inputEl?.value.trim()) {
      this.countEl.setText('');
      return;
    }
    if (total === 0) {
      this.countEl.setText(t('No matches'));
      return;
    }
    const n = this.matchIndex < 0 ? 0 : this.matchIndex + 1;
    this.countEl.setText(
      t('Match N of M')
        .replace('{n}', String(n))
        .replace('{m}', String(total))
    );
  }

  private async runSearch(raw: string): Promise<void> {
    const query = raw.trim();
    const gen = ++this.searchGen;
    this.matches = [];
    this.matchesQuery = query;
    this.matchIndex = -1;
    this.syncCount();

    const view = this.getView();
    if (!view?.search) return;

    if (!query) {
      view.clearSearch?.();
      this.syncCount();
      return;
    }

    try {
      for await (const result of view.search({ query })) {
        if (gen !== this.searchGen) return;
        if (result === 'done') break;
        if (!isSearchYield(result)) continue;
        if (result.subitems?.length) {
          for (const item of result.subitems) {
            if (item.cfi) this.matches.push(item.cfi);
          }
        } else if (result.cfi) {
          this.matches.push(result.cfi);
        }
        this.syncCount();
      }
    } catch (e) {
      if (gen !== this.searchGen) return;
      console.warn('[PandoCit EPUB] search', e);
    }

    if (gen !== this.searchGen) return;
    this.syncCount();
    if (this.matches.length > 0) {
      this.matchIndex = 0;
      this.syncCount();
      await this.goToCurrent();
    }
  }

  private async nextMatch(): Promise<void> {
    const query = this.inputEl?.value.trim() ?? '';
    if (!query) return;
    if (this.matchesQuery !== query || this.matches.length === 0) {
      await this.runSearch(query);
      return;
    }
    this.matchIndex = (this.matchIndex + 1) % this.matches.length;
    this.syncCount();
    await this.goToCurrent();
  }

  private async prevMatch(): Promise<void> {
    const query = this.inputEl?.value.trim() ?? '';
    if (!query) return;
    if (this.matchesQuery !== query || this.matches.length === 0) {
      await this.runSearch(query);
      return;
    }
    this.matchIndex =
      (this.matchIndex - 1 + this.matches.length) % this.matches.length;
    this.syncCount();
    await this.goToCurrent();
  }

  private async goToCurrent(): Promise<void> {
    const cfi = this.matches[this.matchIndex];
    if (!cfi) return;
    const view = this.getView();
    if (!view) return;
    try {
      if (view.showAnnotation) {
        await view.showAnnotation({ value: cfi });
      } else {
        await view.goTo?.(cfi);
      }
    } catch (e) {
      console.warn('[PandoCit EPUB] go to search match', e);
    }
  }
}
