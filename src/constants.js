export const SUPPORTED_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.avif', '.heic', '.heif'
]);

export const WATERMARK_HINT = /(?:watermark|sample|preview|proof|copyright|do\s*not\s*copy|demo|stock|shutterstock|alamy|dreamstime|depositphotos|123rf|istock|freepik|adobe\s*stock|https?:\/\/|www\.|\.(?:com|net|org|in)\b)/i;

export const PROTECTED_TEXT = /(?:bed(?:room)?|bath|kitchen|living|dining|balcony|toilet|utility|foyer|lobby|terrace|floor|plan|master|site|road|street|sector|tower|block|unit|north|south|east|west|carpet|built[ -]?up|sq\.?\s*(?:ft|m)|meter|metre|mm\b|cm\b|bhk|amenit|specification|location|entrance|exit|lift|stair|parking|garden|project)/i;

export const MAX_ATTEMPTS = 3;
