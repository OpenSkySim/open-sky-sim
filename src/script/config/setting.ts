export type SettingListener<T> = (value: T) => void;

export interface SettingRules<T> {
    /** Brings any value into range; applied to the initial value and to every set. */
    normalize?: (value: T) => T;
    /** Whether two values are the same, so a set changes nothing (default ===). */
    same?: (a: T, b: T) => boolean;
    /** A set to a value this refuses is ignored, not normalized. */
    accepts?: (value: T) => boolean;
}

/** One user setting: its value, and the listeners told when it changes. */
export class Setting<T> {
    protected active: T;
    private readonly listeners = new Set<SettingListener<T>>();
    private readonly normalize: (value: T) => T;
    private readonly same: (a: T, b: T) => boolean;
    private readonly accepts: (value: T) => boolean;

    constructor(initial: T, rules: SettingRules<T> = {}) {
        this.normalize = rules.normalize ?? (v => v);
        this.same = rules.same ?? ((a, b) => a === b);
        this.accepts = rules.accepts ?? (() => true);
        this.active = this.normalize(initial);
    }

    getActive(): T {
        return this.active;
    }

    setActive(value: T): void {
        if (!this.accepts(value)) return;
        const next = this.normalize(value);
        if (this.same(next, this.active)) return;
        this.active = next;
        this.notifyActive();
    }

    /** Push the current value to listeners (used once after they register). */
    notifyActive(): void {
        for (const listener of this.listeners) {
            listener(this.getActive());
        }
    }

    addChangeListener(listener: SettingListener<T>): void {
        this.listeners.add(listener);
    }
}
