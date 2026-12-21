// Fills a few gaps in jsdom so that ordinary browser APIs behave in tests roughly as
// they do in a browser. It adds behaviour jsdom lacks; it does not change anything
// jsdom already implements.
//
// - HTMLDialogElement.show / showModal / close (jsdom has the element but not the methods).
//   A modal dialog gets focus on open, Escape fires "cancel" and then closes it, and Tab /
//   Shift+Tab cycle inside it, as the rest of a page is inert in a browser.
// - HTMLInputElement.showPicker (it opens the same picker as click() does).
// - Element.scrollIntoView and window.matchMedia (often called by UI code; no-ops here).

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

function focusables(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest("[hidden], [inert]"));
}

const modals: HTMLDialogElement[] = [];
const topModal = () => {
  for (let i = modals.length - 1; i >= 0; i--) {
    const d = modals[i];
    if (d.isConnected && d.open) return d;
    modals.splice(i, 1);
  }
  return null;
};

if (typeof HTMLDialogElement !== "undefined") {
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & Record<string, unknown>;
  if (typeof proto.show !== "function") {
    proto.show = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
  }
  if (typeof proto.showModal !== "function") {
    proto.showModal = function (this: HTMLDialogElement) {
      if (this.open) return;
      this.setAttribute("open", "");
      modals.push(this);
      const target = this.querySelector<HTMLElement>("[autofocus]") ?? focusables(this)[0];
      if (target && !this.contains(document.activeElement)) target.focus();
    };
  }
  if (typeof proto.close !== "function") {
    proto.close = function (this: HTMLDialogElement, returnValue?: string) {
      if (!this.open) return;
      this.removeAttribute("open");
      const i = modals.indexOf(this);
      if (i >= 0) modals.splice(i, 1);
      if (returnValue !== undefined) this.returnValue = returnValue;
      this.dispatchEvent(new Event("close"));
    };
  }

  document.addEventListener("keydown", (e) => {
    const dialog = topModal();
    if (!dialog || e.defaultPrevented) return;
    if (e.key === "Escape") {
      const cancel = new Event("cancel", { cancelable: true });
      if (dialog.dispatchEvent(cancel)) dialog.close();
    } else if (e.key === "Tab") {
      const items = focusables(dialog);
      if (items.length === 0) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === -1 || i === items.length - 1 ? 0 : i + 1;
      e.preventDefault();
      items[next].focus();
    }
  });
}

if (typeof HTMLInputElement !== "undefined" && typeof (HTMLInputElement.prototype as { showPicker?: unknown }).showPicker !== "function") {
  (HTMLInputElement.prototype as unknown as { showPicker: () => void }).showPicker = function (this: HTMLInputElement) {
    this.click();
  };
}

if (typeof Element !== "undefined" && typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = function () {};
}

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
