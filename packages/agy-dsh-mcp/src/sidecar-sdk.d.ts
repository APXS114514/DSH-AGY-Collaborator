declare module 'sidecar_sdk' {
  export class Response {
    constructor(
      body: string | Buffer,
      init?: {
        status?: number;
        contentType?: string;
        headers?: Record<string, string>;
      },
    );
  }

  export class SidecarApp {
    config: Record<string, string | undefined>;
    page(
      route: string,
      handler: (data: Record<string, unknown>) => string | Promise<string>,
    ): void;
    api(
      route: string,
      handler: (data: Record<string, unknown>) => unknown,
      method?: 'GET' | 'POST' | 'PUT' | 'DELETE',
    ): void;
    run(): void;
  }
}
