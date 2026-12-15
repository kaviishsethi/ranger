// Railway's deploy health check: the server is up and serving routes.
export const dynamic = "force-dynamic";
export const GET = () => Response.json({ ok: true });
