interface TelegramAccountFixture {
  telegramId: number;
  userId: number;
  appUserId: number;
}

export function accountMappingRow(sql: string, key: unknown, accounts: readonly TelegramAccountFixture[]) {
  if (sql.includes('JOIN password_credentials AS credentials')) {
    const account = accounts.find(item => String(item.telegramId) === key);
    return account ? { user_id: account.userId, app_user_id: account.appUserId, login: null, password_configured: 0 } : null;
  }
  if (sql.includes('FROM password_credentials AS credentials')) {
    const account = accounts.find(item => item.userId === key);
    return account ? { app_user_id: account.appUserId, telegram_user_id: String(account.telegramId) } : null;
  }
  throw new Error('Unexpected account mapping query');
}

export function telegramAccountDb(...telegramIds: number[]): D1Database {
  const accounts = telegramIds.map((telegramId, index) => ({
    telegramId, userId: telegramId, appUserId: index + 1,
  }));
  return { prepare: (sql: string) => ({
    bind: (key: unknown) => ({ first: async () => accountMappingRow(sql, key, accounts) }),
  }) } as unknown as D1Database;
}
