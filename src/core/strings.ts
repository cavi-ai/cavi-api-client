/** Remove a repeated single-character suffix in one pass. */
export function trimTrailingCharacter(value: string, character: "/" | "-" | "_"): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === character) {
    end -= 1;
  }
  return value.slice(0, end);
}
