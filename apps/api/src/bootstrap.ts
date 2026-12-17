import { INestApplication, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "./app.module";
import { loadConfig } from "./config";

export async function createApp(): Promise<INestApplication> {
  const cfg = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: cfg.nodeEnv === "test" ? ["error"] : ["log", "warn", "error"],
  });
  const http = app.getHttpAdapter().getInstance() as {
    disable: (k: string) => void;
    set: (k: string, v: unknown) => void;
  };
  http.disable("x-powered-by");
  if (cfg.trustProxy) http.set("trust proxy", cfg.trustProxy);
  // Header keamanan dasar; respons API berisi data transaksi sehingga tidak boleh di-cache.
  app.use(
    (
      req: { path: string },
      res: { setHeader: (k: string, v: string) => void },
      next: () => void,
    ) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Referrer-Policy", "no-referrer");
      if (req.path.startsWith("/api/v1"))
        res.setHeader("Cache-Control", "no-store");
      next();
    },
  );
  // Lampiran bukti dikirim sebagai base64 (maks 3 MB per berkas => ~4 MB JSON).
  app.useBodyParser("json", { limit: "5mb" });
  app.useBodyParser("urlencoded", { extended: true, limit: "100kb" });
  app.setGlobalPrefix("api/v1");
  app.enableCors({ origin: cfg.corsOrigins, credentials: true });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  if (cfg.swaggerEnabled) {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle("Resto Etha POS API")
        .setVersion("0.1.0")
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup("api/docs", app, doc);
  }
  return app;
}
