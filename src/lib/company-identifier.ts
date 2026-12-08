export const COMPANY_IDENTIFIER_PATTERN = '[0-9]{8}|[0-9]{10}';
const identifierRegex = new RegExp(`^(?:${COMPANY_IDENTIFIER_PATTERN})$`);

export const COMPANY_IDENTIFIER_HINT = '8 цифр для юрособи (ЄДРПОУ) або 10 цифр для ФОП (РНОКПП).';
export const COMPANY_IDENTIFIER_ERROR = `Введіть код компанії: ${COMPANY_IDENTIFIER_HINT}`;

export function normalizeCompanyIdentifier(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const code = value.trim();
    return identifierRegex.test(code) ? code : null;
}
