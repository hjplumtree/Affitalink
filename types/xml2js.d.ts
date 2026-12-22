declare module "xml2js" {
  export function parseStringPromise(xml: string): Promise<unknown>;

  export class Builder {
    constructor(options?: { headless?: boolean });
    buildObject(value: object): string;
  }
}
