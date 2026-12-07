'use server';

import { formatDateToYYYYMMDD, parseExactCalendarDate } from "@/lib/nbu-api";
import { db } from "@/lib/db";
import { acquireOperationLock } from "@/lib/operations";

export interface ExchangeRateData {
    currencyCode: string;
    currencyName: string;
    rate: number;
}

/**
 * Отримати курси валют на конкретну дату
 * Спочатку перевіряє БД, якщо немає - робить API запит і зберігає в БД
 */
export async function getExchangeRatesForDate(date: Date): Promise<ExchangeRateData[]> {
    try {
        const dateOnly = new Date(date);
        dateOnly.setHours(0, 0, 0, 0);

        // Спочатку перевіряємо БД
        let dbRates: any[] = [];
        try {
            // Використовуємо $queryRaw для безпечного доступу до БД
            const result = await db.$queryRaw`
                SELECT "currencyCode", "currencyName", rate, date
                FROM "ExchangeRate"
                WHERE date = ${dateOnly}::date
                ORDER BY "currencyCode" ASC
            `;
            dbRates = Array.isArray(result) ? result : [];
        } catch (dbError) {
            // Якщо таблиця не існує або помилка доступу, продовжуємо з API
            console.log('Could not query ExchangeRate table, will fetch from API:', dbError);
        }

        // Якщо є дані в БД, повертаємо їх
        if (dbRates.length > 0) {
            return dbRates.map((rate: any) => ({
                currencyCode: rate.currencyCode || '',
                currencyName: rate.currencyName || rate.currencyCode || '',
                rate: Number(rate.rate) || 0
            }));
        }

        // Якщо немає в БД, робимо API запит напряму
        const dateStr = formatDateToYYYYMMDD(dateOnly);

        // Dedupe concurrent fetches for the same date. This does NOT limit sequential calls.
        // If another request is already fetching this date, wait briefly for DB to populate.
        try {
            const ttlMs = 30 * 1000;
            const lockKey = `exchange_rates_fetch_${dateStr}`;
            const lock = await acquireOperationLock({
                scopeKey: lockKey,
                operation: 'FETCH_EXCHANGE_RATES',
                companyId: null,
                userId: null,
                ttlMs,
            });

            if (!lock.ok && lock.reason === 'locked') {
                for (let attempt = 0; attempt < 10; attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 300));
                    try {
                        const result = await db.$queryRaw`
                            SELECT "currencyCode", "currencyName", rate, date
                            FROM "ExchangeRate"
                            WHERE date = ${dateOnly}::date
                            ORDER BY "currencyCode" ASC
                        `;
                        const refreshed = Array.isArray(result) ? result : [];
                        if (refreshed.length > 0) {
                            return refreshed.map((rate: any) => ({
                                currencyCode: rate.currencyCode || '',
                                currencyName: rate.currencyName || rate.currencyCode || '',
                                rate: Number(rate.rate) || 0
                            }));
                        }
                    } catch {
                        // ignore and continue waiting
                    }
                }
                // If still missing after waiting, proceed with direct API fetch (best-effort).
            }
        } catch {
            // ignore lock errors and proceed
        }

        const url = `https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?date=${dateStr}&json`;
        
        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    'Accept': 'application/json',
                },
                cache: 'no-store'
            });

            if (!response.ok) {
                console.error(`NBU API error for ${dateStr}:`, response.status, response.statusText);
                return [];
            }

            const apiRates: Array<{ r030: number; txt: string; rate: number; cc: string; exchangedate: string }> = await response.json();
            
            if (!apiRates || apiRates.length === 0) {
                console.log(`No exchange rates from API for date ${dateStr}`);
                return [];
            }

            // Зберігаємо в БД
            try {
                const dateOnlyForDB = new Date(dateOnly);
                dateOnlyForDB.setHours(0, 0, 0, 0);
                
                for (const rate of apiRates) {
                    try {
                        // Використовуємо $executeRaw для вставки/оновлення
                        await db.$executeRaw`
                            INSERT INTO "ExchangeRate" (id, date, "currencyCode", rate, "currencyName", "createdAt", "updatedAt")
                            VALUES (gen_random_uuid(), ${dateOnlyForDB}::date, ${rate.cc}, ${rate.rate}, ${rate.txt}, NOW(), NOW())
                            ON CONFLICT (date, "currencyCode")
                            DO UPDATE SET
                                rate = EXCLUDED.rate,
                                "currencyName" = EXCLUDED."currencyName",
                                "updatedAt" = NOW()
                        `;
                    } catch (dbError) {
                        console.error(`Error saving rate for ${rate.cc}:`, dbError);
                    }
                }
            } catch (syncError) {
                console.error('Error syncing exchange rates to DB:', syncError);
                // Продовжуємо навіть якщо синхронізація не вдалася
            }

            // Повертаємо дані
            return apiRates.map(rate => ({
                currencyCode: rate.cc,
                currencyName: rate.txt,
                rate: rate.rate
            }));
        } catch (error) {
            console.error(`Error fetching exchange rates from API for ${dateStr}:`, error);
            return [];
        }
    } catch (error) {
        console.error('Error getting exchange rates:', error);
        return [];
    }
}

/**
 * Отримати курс конкретної валюти на дату
 * Спочатку перевіряє БД, якщо немає - робить API запит і зберігає в БД
 */
/**
 * Accepts the literal calendar date so the browser and server cannot disagree
 * about which day to look up after a serialized Date crosses time zones.
 */
export async function getUSDExchangeRateOnCalendarDate(dateStr: string): Promise<number | null> {
    const date = parseExactCalendarDate(dateStr);
    return date ? getExchangeRateForCurrency('USD', date, true) : null;
}

export async function getExchangeRateForCurrency(
    currencyCode: string,
    date: Date,
    requireExactDate = false
): Promise<number | null> {
    try {
        const dateOnly = new Date(date);
        dateOnly.setHours(0, 0, 0, 0);
        const dateStr = formatDateToYYYYMMDD(dateOnly);
        const dbDate = requireExactDate
            ? dateStr.slice(0, 4) + '-' + dateStr.slice(4, 6) + '-' + dateStr.slice(6, 8)
            : dateOnly;

        // Спочатку перевіряємо БД
        let dbRate: any = null;
        try {
            const result = await db.$queryRaw`
                SELECT rate
                FROM "ExchangeRate"
                WHERE date = ${dbDate}::date
                AND "currencyCode" = ${currencyCode.toUpperCase()}
                LIMIT 1
            `;
            if (Array.isArray(result) && result.length > 0) {
                dbRate = result[0];
            }
        } catch (dbError) {
            console.log('Could not query ExchangeRate table, will fetch from API:', dbError);
        }

        if (dbRate && dbRate.rate) {
            return Number(dbRate.rate);
        }

        // Якщо немає в БД, робимо API запит для всіх валют
        // Dedupe concurrent fetches for the same date (we fetch all currencies for that date anyway).
        // Do not limit sequential requests to avoid breaking extended export.
        try {
            const ttlMs = 30 * 1000;
            const lockKey = `exchange_rates_fetch_${dateStr}`;
            const lock = await acquireOperationLock({
                scopeKey: lockKey,
                operation: 'FETCH_EXCHANGE_RATES',
                companyId: null,
                userId: null,
                ttlMs,
            });

            if (!lock.ok && lock.reason === 'locked') {
                for (let attempt = 0; attempt < 10; attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 300));
                    try {
                        const refreshed = await db.$queryRaw`
                            SELECT rate
                            FROM "ExchangeRate"
                            WHERE date = ${dbDate}::date
                            AND "currencyCode" = ${currencyCode.toUpperCase()}
                            LIMIT 1
                        `;
                        if (Array.isArray(refreshed) && refreshed.length > 0 && (refreshed as any)[0]?.rate) {
                            return Number((refreshed as any)[0].rate);
                        }
                    } catch {
                        // ignore
                    }
                }
                // Still missing - proceed with direct API fetch (best-effort).
            }
        } catch {
            // ignore
        }

        const url = `https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?date=${dateStr}&json`;
        
        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    'Accept': 'application/json',
                },
                cache: 'no-store'
            });

            if (!response.ok) {
                console.error(`NBU API error for ${dateStr}:`, response.status, response.statusText);
                return null;
            }

            let apiRates: Array<{ r030: number; txt: string; rate: number; cc: string; exchangedate: string }> = await response.json();
            if (requireExactDate && Array.isArray(apiRates)) {
                const expectedDate = dateStr.slice(6, 8) + '.' + dateStr.slice(4, 6) + '.' + dateStr.slice(0, 4);
                apiRates = apiRates.filter(rate => rate?.exchangedate === expectedDate && Number.isFinite(rate.rate) && rate.rate > 0);
            }

            if (!apiRates || apiRates.length === 0) {
                return null;
            }

            // Зберігаємо всі курси в БД
            try {
                const dateOnlyForDB = new Date(dateOnly);
                dateOnlyForDB.setHours(0, 0, 0, 0);
                
                for (const rate of apiRates) {
                    try {
                        // Використовуємо $executeRaw для вставки/оновлення
                        await db.$executeRaw`
                            INSERT INTO "ExchangeRate" (id, date, "currencyCode", rate, "currencyName", "createdAt", "updatedAt")
                            VALUES (gen_random_uuid(), ${requireExactDate ? dbDate : dateOnlyForDB}::date, ${rate.cc}, ${rate.rate}, ${rate.txt}, NOW(), NOW())
                            ON CONFLICT (date, "currencyCode")
                            DO UPDATE SET
                                rate = EXCLUDED.rate,
                                "currencyName" = EXCLUDED."currencyName",
                                "updatedAt" = NOW()
                        `;
                    } catch (dbError) {
                        console.error(`Error saving rate for ${rate.cc}:`, dbError);
                    }
                }
            } catch (syncError) {
                console.error('Error syncing exchange rates to DB:', syncError);
            }

            // Знаходимо потрібну валюту
            const rate = apiRates.find(r => r.cc.toUpperCase() === currencyCode.toUpperCase());
            return rate?.rate || null;
        } catch (error) {
            console.error(`Error fetching exchange rates from API for ${dateStr}:`, error);
            return null;
        }
    } catch (error) {
        console.error(`Error getting exchange rate for ${currencyCode}:`, error);
        return null;
    }
}
