type LockTarget = { count: number; original: string };
const locks = new WeakMap<HTMLElement, LockTarget>();

// The dashboard scrolls its main element, not just document.body.
export function lockDialogBackground() {
    const main = document.querySelector<HTMLElement>('main');
    const elements = [document.body, ...(main ? [main] : [])];
    for (const node of elements) {
        const existing = locks.get(node);
        if (existing) existing.count++;
        else {
            locks.set(node, { count: 1, original: node.style.overflow });
            node.style.overflow = 'hidden';
        }
    }
    let released = false;
    return () => {
        if (released) return;
        released = true;
        for (const node of elements) {
            const lock = locks.get(node);
            if (lock && --lock.count === 0) {
                node.style.overflow = lock.original;
                locks.delete(node);
            }
        }
    };
}
