/** Cheap feedback while typing. Git validates the name again on the selected repository. */
export function validBranchName(name: string) {
  return Boolean(name) && name.length <= 250 && name !== 'HEAD'
    && !name.startsWith('-') && !name.endsWith('.') && !name.includes('@{') && !name.includes('..')
    && !/[\u0000-\u001f\u007f\s~^:?*[\\]/u.test(name)
    && name.split('/').every((part) => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'));
}
