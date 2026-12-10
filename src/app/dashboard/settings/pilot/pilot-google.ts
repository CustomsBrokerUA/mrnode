export async function pilotGoogleSettings(userId: string) {
    const { googleSettings } = await import('@/lib/google-auth');
    return googleSettings(userId);
}
