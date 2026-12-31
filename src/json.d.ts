import type { JsonValue } from 'type-fest';

// TypeScript gives what these read the type `any`, which fits every variable without a check. Declared again here, they
// come before its own declarations, so an answer, a file or a saved entry is a JSON value until a check says more.
declare global {
  interface JSON {
    parse(text: string): JsonValue;
  }
  interface Body {
    json(): Promise<JsonValue>;
  }
  interface IDBObjectStore {
    get(key: string): IDBRequest<JsonValue | undefined>;
    getAll(): IDBRequest<JsonValue[]>;
  }
}
