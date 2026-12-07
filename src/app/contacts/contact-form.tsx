'use client';

export function ContactForm() {
    return (
        <form className="space-y-4" onSubmit={(e) => e.preventDefault()}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <label htmlFor="contact-name" className="text-sm font-semibold text-slate-700">Ім'я</label>
                    <input id="contact-name" type="text" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-teal/50" placeholder="Іван" />
                </div>
                <div className="space-y-2">
                    <label htmlFor="contact-email" className="text-sm font-semibold text-slate-700">Email</label>
                    <input id="contact-email" type="email" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-teal/50" placeholder="example@mail.com" />
                </div>
            </div>
            <div className="space-y-2">
                <label htmlFor="contact-subject" className="text-sm font-semibold text-slate-700">Тема</label>
                <input id="contact-subject" type="text" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-teal/50" placeholder="Питання щодо бета-тесту" />
            </div>
            <div className="space-y-2">
                <label htmlFor="contact-message" className="text-sm font-semibold text-slate-700">Повідомлення</label>
                <textarea id="contact-message" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-teal/50 h-32" placeholder="Ваше повідомлення..." />
            </div>
            <button type="submit" className="w-full py-4 bg-brand-teal text-white font-bold rounded-xl hover:bg-cyan-600 transition-all shadow-lg shadow-brand-teal/20">
                Надіслати
            </button>
            <p className="text-xs text-center text-slate-500 mt-4">
                Натискаючи на кнопку, ви погоджуєтесь з обробкою персональних даних.
            </p>
        </form>
    );
}
