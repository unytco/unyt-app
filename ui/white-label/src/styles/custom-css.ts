export const customStyles = new CSSStyleSheet();
customStyles.replaceSync(`

    /*Add your custom CSS here*/

    @keyframes dot-move {
        0%, 20% {
            transform: translateY(0);
        }
        50% {
            transform: translateY(-15px);
        }
        80%, 100% {
            transform: translateY(0);
        }
    }

    .loading-container {
        display: flex;
        justify-content: center;
        align-items: center;
        width: 100%;
        height: 100%;
        min-height: 200px;
        transition: opacity 0.5s ease-in-out;
        flex: 1;
    }

    .loading-dots {
        display: flex;
        gap: 8px;
        font-size: 60px;
        color: var(--sl-color-neutral-0);
        line-height: 0;
        align-items: center;
        justify-content: center;
        transform: translateY(0.1em); /* Visual center adjustment for dot glyphs */
    }

    .loading-dots.dark {
        color: var(--sl-color-neutral-900);
    }

    .dot {
        animation: dot-move 1.2s infinite ease-in-out;
        display: inline-block;
    }

    .dot:nth-child(2) {
        animation-delay: 0.2s;
    }
    .dot:nth-child(3) {
        animation-delay: 0.4s;
    }

    .fade-in-content {
        animation: fade-in 0.5s ease-in-out;
    }

    @keyframes fade-in {
        from {
            opacity: 0;
        }
        to {
            opacity: 1;
        }
    }

    /* Saved contact without network (transfer modal) – message below select-contact */
    .contact-without-network-alert {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 8px;
    }

    /* Transaction and transfer (bridges) modals – field label spacing */
    sl-label {
        display: block;
        margin-bottom: 0.5rem;
    }

    sl-label[for="contact-address"] {
        margin-bottom: 0;
    }

    /* Transaction and transfer (bridges) modals – input background */
    sl-input::part(base),
    sl-textarea::part(base),
    sl-select::part(combobox) {
        background-color: var(--unyt-input-bg);
    }

    /* Transaction and transfer (bridges) modals – placeholder weight */
    sl-input::part(input)::placeholder,
    sl-textarea::part(textarea)::placeholder {
        font-weight: var(--sl-font-weight-light);
    }

    /* Transaction and transfer (bridges) modals – amount input border removal */
    amount-unit-input sl-input::part(base) {
        border: none;
    }

    /* Transaction and transfer (bridges) modals – cancel button (override secondary) */
    sl-button.modal-cancel-btn::part(base) {
        background-color: var(--sl-color-neutral-400);
        border-color: var(--sl-color-neutral-400);
        color: var(--sl-input-background-color);
    }
    sl-button.modal-cancel-btn::part(base):hover {
        background-color: var(--sl-color-neutral-500);
        border-color: var(--sl-color-neutral-500);
    }

`);
