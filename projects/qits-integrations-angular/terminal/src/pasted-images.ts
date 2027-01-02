/** The pasted files that are images (`image/…`); none for a paste of text. */
export function pastedImages(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const files = [...(data.files ?? [])];
  const fromItems = files.length
    ? []
    : [...(data.items ?? [])]
        .filter((item) => item.kind === 'file')
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
  return [...files, ...fromItems].filter((file) => file.type.startsWith('image/'));
}
