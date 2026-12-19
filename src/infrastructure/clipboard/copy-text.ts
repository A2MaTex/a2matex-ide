export async function copyText(text: string): Promise<boolean> {
  // Desktop: ghi thẳng vào clipboard hệ thống từ main process. Cách này không phụ thuộc focus,
  // nên không hỏng khi đang trong dialog (Radix giữ focus nên execCommand copy ra chuỗi rỗng).
  try {
    if (await window.studioHost?.system?.writeClipboardText?.(text)) return true;
  } catch {
    // Fall through to the browser implementations.
  }

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the DOM and Electron clipboard implementations.
    }
  }

  let textarea: HTMLTextAreaElement | null = null;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    if (copied) return true;
  } catch {
    // Fall through to the Electron bridge.
  } finally {
    textarea?.remove();
  }

  return false;
}
