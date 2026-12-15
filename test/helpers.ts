// The namespace of the example resources in the test fixtures
export const EX = "http://example.org/";

export function ex(name: string) {
  return EX + name;
}

// The query without its whitespace, to compare queries regardless of their
// layout
export function withoutWhitespace(query: string) {
  return query.replace(/\s/g, "");
}
