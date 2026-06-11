import { DurableObject } from 'cloudflare:workers';

const portNumber = 8080;
const idleTimeout = 30 * 60_000;

// One named container serves isolated workspaces. A tab cannot create a new
// billable instance by choosing a different workspace name.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.headers.get('Origin') && request.headers.get('Origin') !== url.origin) {
      return Response.json({ error: { code: 'origin', message: 'Use the darkroom on its own origin.' } }, { status: 403 });
    }
    try {
      return await env.DARKROOM.getByName('render').fetch(request);
    } catch {
      return Response.json({ error: { code: 'unavailable', message: 'The render service is unavailable. Reconnect to try again.' } },
        { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
  }
};

export class Darkroom extends DurableObject {
  starting;
  constructor(ctx, env) {
    super(ctx, env);
    if (ctx.container.running) {
      ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(idleTimeout));
    }
  }
  async ready() {
    const container = this.ctx.container;
    if (!container.running) {
      container.start({ image: container.images.base, instance: 'standard-4', enableInternet: false });
    }
    await container.setInactivityTimeout(idleTimeout);
    const port = container.getTcpPort(portNumber);
    for (let i = 0; i < 90; i++) {
      try {
        const response = await port.fetch('http://container/health', { signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.ok) return;
      } catch { /* The HTTP listener starts after the instance. */ }
      await scheduler.wait(350);
    }
    throw new Error('The native render service did not start.');
  }
  async fetch(request) {
    this.starting ??= this.ready().finally(() => { this.starting = undefined; });
    await this.starting;
    const url = new URL(request.url);
    url.protocol = 'http:';
    url.host = 'container';
    const forwarded = new Request(url, request);
    for (const name of ['host', 'cookie', 'cf-access-jwt-assertion', 'cf-access-authenticated-user-email']) forwarded.headers.delete(name);
    return this.ctx.container.getTcpPort(portNumber).fetch(forwarded);
  }
}
