/** Hands a file to the browser's download handling. Works offline, because nothing is requested. */
export function saveFile(content: Blob | Uint8Array<ArrayBuffer>, name: string, type = 'application/octet-stream'): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // The browser reads the URL after this function returns, so it cannot be released right away.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
