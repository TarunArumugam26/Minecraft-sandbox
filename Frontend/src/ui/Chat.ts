export class Chat {
  private readonly root: HTMLDivElement;
  private readonly logEl: HTMLDivElement;
  private readonly formEl: HTMLFormElement;
  private readonly inputEl: HTMLInputElement;

  private enabled = false;
  private inputOpen = false;
  private onSend: ((text: string) => void) | null = null;
  private onCloseCallback: (() => void) | null = null;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.style.cssText = `
      position: fixed; left: 16px; bottom: 86px; width: 360px; max-width: calc(100vw - 32px);
      z-index: 15; display: none; flex-direction: column; gap: 6px;
      font-family: 'Inter', sans-serif;
    `;

    this.logEl = document.createElement('div');
    this.logEl.style.cssText = `
      display: flex; flex-direction: column; gap: 4px; max-height: 180px;
      overflow-y: auto; padding: 8px 10px; border-radius: 8px;
      background: rgba(13, 17, 23, 0.58); pointer-events: none;
    `;

    this.formEl = document.createElement('form');
    this.formEl.style.cssText = 'display: none;';
    this.inputEl = document.createElement('input');
    this.inputEl.type = 'text';
    this.inputEl.maxLength = 200;
    this.inputEl.placeholder = 'Type message and press Enter...';
    this.inputEl.style.cssText = `
      width: 100%; padding: 8px 10px; border-radius: 7px;
      border: 1px solid rgba(88, 166, 255, 0.65); background: rgba(13, 17, 23, 0.92);
      color: #f0f6fc; font-size: 13px; outline: none;
    `;

    this.formEl.appendChild(this.inputEl);
    this.formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.inputEl.value.trim();
      if (text && this.onSend) {
        this.onSend(text);
      }
      this.inputEl.value = '';
      this.closeInput();
    });

    this.inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.inputEl.value = '';
        this.closeInput();
      }
    });

    this.root.appendChild(this.logEl);
    this.root.appendChild(this.formEl);
    parent.appendChild(this.root);
  }

  configure(
    enabled: boolean,
    onSend?: (text: string) => void,
    onClose?: () => void,
  ): void {
    this.enabled = enabled;
    this.onSend = onSend ?? null;
    this.onCloseCallback = onClose ?? null;
    this.reset();
    this.root.style.display = enabled ? 'flex' : 'none';
  }

  isOpen(): boolean {
    return this.enabled && this.inputOpen;
  }

  openInput(): void {
    if (!this.enabled) return;
    this.inputOpen = true;
    this.formEl.style.display = 'block';
    this.inputEl.focus();
  }

  closeInput(): void {
    if (!this.inputOpen) return;
    this.inputOpen = false;
    this.formEl.style.display = 'none';
    this.inputEl.blur();
    if (this.onCloseCallback) this.onCloseCallback();
  }

  addMessage(sender: string, text: string): void {
    if (!this.enabled) return;
    const row = document.createElement('div');
    row.style.cssText = 'font-size:13px;line-height:1.35;color:#e6edf3;word-break:break-word;';

    const nameSpan = document.createElement('span');
    nameSpan.textContent = `<${sender}> `;
    nameSpan.style.cssText = 'color:#79c0ff;font-weight:600;';

    const bodySpan = document.createElement('span');
    bodySpan.textContent = text; // textContent prevents XSS

    row.appendChild(nameSpan);
    row.appendChild(bodySpan);
    this.logEl.appendChild(row);

    while (this.logEl.children.length > 40) {
      this.logEl.firstElementChild?.remove();
    }
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  addSystemMessage(text: string): void {
    if (!this.enabled) return;
    const row = document.createElement('div');
    row.style.cssText = 'font-size:12px;color:#8b949e;font-style:italic;';
    row.textContent = text;
    this.logEl.appendChild(row);
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  reset(): void {
    this.inputOpen = false;
    this.formEl.style.display = 'none';
    this.inputEl.value = '';
    this.logEl.innerHTML = '';
  }

  dispose(): void {
    this.root.remove();
  }
}
