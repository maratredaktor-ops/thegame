import { expect, test } from "@playwright/test";
import { accessSessionPath, adminSessionPath, invitationsPath, playerSessionPath } from "@sbs/contracts";

test("the admin sign-in and game commands work alongside an engineer session", async ({ page }) => {
  await page.goto("/admin");
  const formHeading = page.getByRole("heading", { name: "Вход администратора" });
  const login = page.getByLabel("Логин", { exact: true });
  const password = page.getByLabel("Пароль", { exact: true });
  const signIn = page.getByRole("button", { name: "Войти", exact: true });
  await expect(formHeading).toBeVisible();
  await expect(password).toHaveAttribute("type", "password");

  const invite = await page.request.post(invitationsPath, {
    headers: { authorization: "Bearer mvp-01-e2e" },
    data: { playerId: "engineer-a" },
  });
  expect(invite.status()).toBe(201);
  const player = await page.request.post(playerSessionPath, { data: { code: (await invite.json()).code } });
  expect(player.status()).toBe(204);
  const commandPath = "/api/v1/worlds/winter-pilot/entities/lamp-01/commands";
  const playerCommand = await page.request.post(commandPath, {
    data: { commandId: "admin-test-lamp", type: "setState", lit: true },
  });
  expect(playerCommand.status()).toBe(401);
  await page.reload();
  await expect(formHeading).toBeVisible();

  await login.fill("test-admin");
  await password.fill("wrong-password");
  await signIn.click();
  await expect(page.getByRole("alert")).toHaveText("Неверный логин или пароль.");
  expect((await page.request.get(adminSessionPath)).status()).toBe(401);

  await password.fill("admin-test-secret");
  await signIn.click();
  await expect(page.getByText("Администратор", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Состояние фонаря")).toHaveText("Выключен");
  await page.getByRole("button", { name: "Включить фонарь" }).click();
  await expect(page.getByLabel("Состояние фонаря")).toHaveText("Включён");

  await page.reload();
  await expect(page.getByLabel("Состояние фонаря")).toHaveText("Включён");
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(formHeading).toBeVisible();
  expect((await page.request.get(adminSessionPath)).status()).toBe(401);
  expect((await page.request.get(accessSessionPath)).status()).toBe(204);
});
