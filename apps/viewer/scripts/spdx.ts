/**
 * Se a expressão de licença deixa usar o componente só sob a Apache-2.0, cujo texto é o mesmo
 * para todos: `MIT OR Apache-2.0` deixa, `Apache-2.0 AND MIT` não.
 */
export function allowsApacheAlone(expression: string): boolean {
  // A barra é o "ou" das crates antigas.
  const tokens = expression.replaceAll("/", " OR ").match(/[()]|[^\s()]+/g) ?? [];
  let position = 0;
  const take = (token: string): boolean => {
    if (tokens[position] !== token) return false;
    position += 1;
    return true;
  };
  const atom = (): boolean => {
    if (take("(")) {
      const inside = either();
      if (!take(")")) throw new Error(`expressão de licença sem fechar: ${expression}`);
      return inside;
    }
    const license = tokens[position];
    position += 1;
    // `Apache-2.0 WITH …` é outra licença, com um texto a mais.
    if (take("WITH")) {
      position += 1;
      return false;
    }
    return license === "Apache-2.0";
  };
  const both = (): boolean => {
    let allowed = atom();
    while (take("AND")) allowed = atom() && allowed;
    return allowed;
  };
  const either = (): boolean => {
    let allowed = both();
    while (take("OR")) allowed = both() || allowed;
    return allowed;
  };
  const allowed = either();
  if (position !== tokens.length) throw new Error(`expressão de licença: ${expression}`);
  return allowed;
}
