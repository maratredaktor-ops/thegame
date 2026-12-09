import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { adminSessionPath, gameEntryPath, invitationsPath, playerSessionPath, worldMessageSchema, worldStreamPath } from "@sbs/contracts";

function watchIdentity(page: Page) {
  const identities: string[] = [];
  page.on("websocket", (socket) => {
    if (!socket.url().endsWith(worldStreamPath)) return;
    socket.on("framereceived", ({ payload }) => {
      const message = worldMessageSchema.safeParse(JSON.parse(payload.toString()));
      const data = message.data;
      if (data?.type === "snapshot" && data.self) identities.push(data.self.playerId);
    });
  });
  return identities;
}

test("engineer entry shows the phone and keeps separate profiles across reloads", async ({ browser, baseURL }) => {
  const first = await browser.newContext({ baseURL });
  const second = await browser.newContext({ baseURL });
  try {
    const [page, other] = await Promise.all([first.newPage(), second.newPage()]);
    const ids = watchIdentity(page);
    const otherIds = watchIdentity(other);
    await page.goto("/");
    const title = page.getByRole("heading", { name: "Присоединяйтесь к команде Сбер-сервис!" });
    await expect(title).toBeVisible();
    await expect.poll(() => page.locator(".engineer-entry__backdrop").evaluate(
      (backdrop: HTMLImageElement) => backdrop.naturalWidth,
    )).toBeGreaterThan(0);
    await expect(page.getByRole("textbox")).toHaveCount(2);
    expect((await page.request.post(gameEntryPath, { data: { name: " ", city: "" } })).status()).toBe(400);

    await page.getByLabel("Имя", { exact: true }).fill("Саша-7 ✨");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(page.getByLabel("Ревизия")).toBeVisible();
    await expect.poll(() => ids.length).toBe(1);
    await page.reload();
    await expect(page.getByLabel("Ревизия")).toBeVisible();
    await expect.poll(() => ids.length).toBe(2);
    expect(ids[1]).toBe(ids[0]);
    await expect(title).toHaveCount(0);
    expect((await page.request.get(adminSessionPath)).status()).toBe(401);

    await other.goto("/");
    await other.getByLabel("Имя", { exact: true }).fill("Саша-7 ✨");
    await other.getByLabel("Город", { exact: true }).fill("Город №42 / тест");
    await other.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(other.getByLabel("Ревизия")).toBeVisible();
    await expect.poll(() => otherIds.length).toBe(1);
    expect(otherIds[0]).not.toBe(ids[0]);

    const invitation = await other.request.post(invitationsPath, {
      headers: { authorization: "Bearer mvp-01-e2e" }, data: { playerId: "engineer-b" },
    });
    expect(invitation.status()).toBe(201);
    const legacy = await other.request.post(playerSessionPath, { data: { code: (await invitation.json()).code } });
    expect(legacy.status()).toBe(204);
    await other.goto("/");
    await expect(other.getByRole("heading", { name: "Присоединяйтесь к команде Сбер-сервис!" })).toBeVisible();
    await other.getByLabel("Имя", { exact: true }).fill("Инженер Б");
    await other.getByRole("button", { name: "Войти", exact: true }).click();
    await expect.poll(() => otherIds.at(-1)).toBe("engineer-b");
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

test("engineer sign-out in the phone revokes the cookie across tabs and keeps admin access separate", async ({ page, context }) => {
  const opened = await page.request.post(gameEntryPath, { data: { name: "Инженер на выход", city: "" } });
  expect(opened.status()).toBe(204);
  const original = (await context.cookies()).find(({ name }) => name === "sbs_session");
  expect(original).toBeDefined();
  const admin = await page.request.post(adminSessionPath, {
    data: { login: "test-admin", password: "admin-test-secret" },
  });
  expect(admin.status()).toBe(204);

  const other = await context.newPage();
  await Promise.all([page.goto("/"), other.goto("/")]);
  await expect(page.getByLabel("Ревизия")).toBeVisible();
  await expect(other.getByLabel("Ревизия")).toBeVisible();
  await page.getByRole("button", { name: "Смартфон", exact: true }).click();
  const phone = page.getByRole("region", { name: "Смартфон инженера" });
  const exit = phone.getByRole("button", { name: "Выйти", exact: true });

  await page.route("**" + playerSessionPath, (route) => route.fulfill({ status: 503 }));
  await exit.click();
  await expect(page.getByRole("alert")).toContainText("Не удалось выйти из игры.");
  await expect(phone).toBeVisible();
  await page.unroute("**" + playerSessionPath);

  await exit.click();
  const title = "Присоединяйтесь к команде Сбер-сервис!";
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(other.getByRole("heading", { name: title })).toBeVisible();
  expect((await context.cookies()).some(({ name }) => name === "sbs_session")).toBe(false);
  expect((await page.request.get(gameEntryPath, {
    headers: { cookie: `${original!.name}=${original!.value}` },
  })).status()).toBe(401);
  expect((await page.request.get(adminSessionPath)).status()).toBe(204);
  await page.reload();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
});
