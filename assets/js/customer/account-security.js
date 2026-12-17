/* REMS Customer Account V1: isolated from booking, shopping and staff scripts. */
(() => {
    'use strict';
    const customer = document.querySelector('#customer-portal');
    const authForm = document.querySelector('#auth-form');
    const csrf = () => customer?.dataset.csrf || authForm?.elements.csrf?.value || '';
    const node = (tag, cls = '', value) => {
        const el = document.createElement(tag);
        if (cls) el.className = cls;
        if (value !== undefined) el.textContent = value;
        return el;
    };
    const btn = (label, type = 'button', cls = 'filter') => {
        const el = node('button', cls, label);
        el.type = type;
        return el;
    };
    const field = (form, label, name, type = 'text', options = {}) => {
        const wrap = node('label', 'rems-security-field');
        wrap.append(node('span', '', label));
        const input = node('input');
        input.name = name;
        input.type = type;
        input.required = true;
        Object.assign(input, options);
        if (type === 'password') {
            const line = node('span', 'rems-security-password');
            const toggle = btn('Show', 'button', 'rems-security-show');
            toggle.setAttribute('aria-label', 'Show ' + label.toLowerCase());
            toggle.setAttribute('aria-pressed', 'false');
            toggle.onclick = () => {
                const shown = input.type === 'password';
                input.type = shown ? 'text' : 'password';
                toggle.textContent = shown ? 'Hide' : 'Show';
                toggle.setAttribute('aria-pressed', String(shown));
                toggle.setAttribute(
                    'aria-label',
                    (shown ? 'Hide ' : 'Show ') + label.toLowerCase()
                );
            };
            line.append(input, toggle);
            wrap.append(line);
        } else wrap.append(input);
        form.append(wrap);
        return { wrap, input };
    };
    const passwordOptions = { maxLength: 72, autocomplete: 'current-password' };
    const newOptions = { minLength: 12, maxLength: 72, autocomplete: 'new-password' };
    const codeOptions = {
        inputMode: 'numeric',
        maxLength: 6,
        pattern: '[0-9]{6}',
        autocomplete: 'one-time-code',
        placeholder: '6-digit code'
    };
    function feedback(form) {
        const status = node('p', 'rems-security-feedback');
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        status.hidden = true;
        form.append(status);
        return (message, error = false) => {
            status.textContent = message;
            status.hidden = !message;
            status.dataset.error = String(error);
        };
    }
    async function request(operation, values = {}) {
        const fields = new FormData();
        fields.set('action', 'customer_update_profile');
        fields.set('operation', operation);
        fields.set('csrf', csrf());
        Object.entries(values).forEach(([key, value]) => fields.set(key, value));
        const response = await fetch(location.pathname, {
            method: 'POST',
            body: fields,
            cache: 'no-store',
            credentials: 'same-origin'
        });
        let result;
        try {
            result = await response.json();
        } catch {
            throw new Error('The server could not process the request. Refresh and try again.');
        }
        if (!response.ok) throw new Error(result.message || 'Unable to complete the request.');
        return result;
    }
    function lock(form, busy) {
        if (busy) {
            for (const el of form.querySelectorAll('button,input')) {
                el.dataset.remsWasDisabled = String(el.disabled);
                el.disabled = true;
            }
            form.setAttribute('aria-busy', 'true');
        } else {
            for (const el of form.querySelectorAll('button,input')) {
                if (el.dataset.remsWasDisabled !== undefined) {
                    el.disabled = el.dataset.remsWasDisabled === 'true';
                    delete el.dataset.remsWasDisabled;
                }
            }
            form.removeAttribute('aria-busy');
        }
    }
    function clearPasswords(form) {
        for (const el of form.querySelectorAll(
            'input[autocomplete="current-password"], input[autocomplete="new-password"]'
        )) {
            el.value = '';
            el.type = 'password';
            const toggle = el.parentElement.querySelector('.rems-security-show');
            if (toggle) {
                toggle.textContent = 'Show';
                toggle.setAttribute('aria-pressed', 'false');
            }
        }
    }
    const style = node('style');
    style.textContent = `
    .rems-security-section h3{margin-bottom:10px!important}
    .rems-security-line{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0}
    .rems-security-line+.rems-security-line{border-top:1px solid #e9e1d7}
    .rems-security-identity{display:grid;gap:4px;min-width:0;overflow-wrap:anywhere}
    .rems-security-identity strong{font-size:13px;color:#49382e}
    .rems-security-identity small,.rems-security-hint{font-size:12px;color:#857568;line-height:1.45;margin:0}
    .rems-security-badge{font-size:11px;color:#815317;background:#faedcf;border-radius:20px;width:max-content;padding:3px 8px}
    .rems-security-badge[data-verified=true]{color:#486744;background:#e8efe2}
    .rems-security-section button{white-space:normal}
    .rems-security-form{display:grid;gap:10px;padding:12px;border:1px solid #e3d8ca;border-radius:9px;background:#faf6ef;margin:4px 0 10px}
    .rems-security-form[hidden],.rems-security-form [hidden]{display:none!important}
    .rems-security-field{display:grid!important;gap:5px;margin:0!important;font-size:.84rem;color:#63452e;min-width:0;text-align:left}
    .rems-security-field input{box-sizing:border-box;width:100%;min-width:0;height:40px;padding:8px 10px;font:inherit;border:1px solid #ded5cd;border-radius:8px;background:#fffdfa;color:#49382e}
    .rems-security-password{display:flex;gap:5px;align-items:stretch}
    .rems-security-password input{flex:1;min-width:0}
    .rems-security-show{padding:0 10px;font-size:12px!important;border:1px solid #ded5cd;background:#fffdfa;color:#79543a;border-radius:8px;cursor:pointer}
    .rems-security-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
    .rems-security-feedback{margin:0;font-size:12px;color:#486744;line-height:1.5;overflow-wrap:anywhere}
    .rems-security-feedback[data-error=true]{color:#a33c27}
    .rems-security-form input:focus-visible,.rems-security-form button:focus-visible{outline:2px solid #b74720;outline-offset:2px}
    #auth-recovery .rems-security-form{margin:10px 0;text-align:left}
    #auth-recovery .rems-security-form .primary{width:auto;min-height:38px}
    #auth-recovery .rems-security-form .filter{border:1px solid #ded5cd;background:#fffdfa;color:#79543a;border-radius:8px;padding:8px 12px}
    @media(max-width:480px){.rems-security-line{align-items:flex-start;flex-direction:column}.rems-security-line>button{width:100%}.rems-security-actions>button{flex:1}}
    `;
    document.head.append(style);

    const profile = document.querySelector('#portal-profile-dialog');
    const openProfile = document.querySelector('#portal-open-profile');
    if (customer && profile && openProfile) {
        let current = null,
            busy = false,
            emailStage = false,
            loadSequence = 0;
        const sec = node('section', 'portal-profile-section rems-security-section');
        sec.append(node('h3', '', 'Account Security'));
        const emailLine = node('div', 'rems-security-line');
        const emailIdentity = node('div', 'rems-security-identity');
        const emailText = node('strong', '', 'Registered email');
        const badge = node('span', 'rems-security-badge', 'Checking verification...');
        emailIdentity.append(
            emailText,
            badge,
            node('small', '', 'Verify your account email to enable password recovery.')
        );
        const manage = btn('Manage email', 'button', 'portal-profile-edit-button');
        manage.disabled = true;
        emailLine.append(emailIdentity, manage);
        sec.append(emailLine);
        const emailForm = node('form', 'rems-security-form');
        emailForm.hidden = true;
        const email = field(emailForm, 'Email address', 'email', 'email', {
            maxLength: 150,
            autocomplete: 'email'
        }).input;
        const emailPw = field(
            emailForm,
            'Current password',
            'current_password',
            'password',
            passwordOptions
        ).input;
        const code = field(emailForm, 'Verification code', 'code', 'text', codeOptions);
        code.wrap.hidden = true;
        code.input.disabled = true;
        code.input.required = false;
        const emailHint = node(
            'p',
            'rems-security-hint',
            'A code will be sent to the email you enter. Your existing email will not change until the code is verified.'
        );
        emailForm.append(emailHint);
        const emailMsg = feedback(emailForm);
        const emailActions = node('div', 'rems-security-actions');
        const emailCancel = btn('Cancel');
        const emailSubmit = btn('Send code', 'submit', 'primary');
        emailActions.append(emailCancel, emailSubmit);
        emailForm.append(emailActions);
        sec.append(emailForm);

        const passLine = node('div', 'rems-security-line');
        const passIdentity = node('div', 'rems-security-identity');
        passIdentity.append(
            node('strong', '', 'Password'),
            node('small', '', 'Use a password of at least 12 characters.')
        );
        const change = btn('Change password', 'button', 'portal-profile-edit-button');
        passLine.append(passIdentity, change);
        sec.append(passLine);
        const passForm = node('form', 'rems-security-form');
        passForm.hidden = true;
        const old = field(
            passForm,
            'Current password',
            'current_password',
            'password',
            passwordOptions
        ).input;
        const next = field(passForm, 'New password', 'new_password', 'password', newOptions).input;
        const confirm = field(
            passForm,
            'Confirm new password',
            'confirmation',
            'password',
            newOptions
        ).input;
        passForm.append(
            node(
                'p',
                'rems-security-hint',
                'Changing your password signs out your customer sessions. Sign in again using the new password.'
            )
        );
        const passMsg = feedback(passForm),
            passActions = node('div', 'rems-security-actions');
        const passCancel = btn('Cancel'),
            passSubmit = btn('Update password', 'submit', 'primary');
        passActions.append(passCancel, passSubmit);
        passForm.append(passActions);
        sec.append(passForm);
        const done = profile.querySelector('#portal-profile-done');
        (profile.querySelector('.portal-profile-note') || done)?.before(sec);

        // Keep the existing profile form; display and accept the local 11-digit mobile format.
        const phone = profile.querySelector('#portal-profile-edit-form input[name="phone"]');
        const phoneText = profile.querySelector('[data-profile-value="phone"]');
        const localPhone = (value) => value.trim().replace(/^\+63(?=9[0-9]{9}$)/, '0');
        const displayPhone = () => {
            if (phoneText) {
                const value = localPhone(phoneText.textContent);
                if (value !== phoneText.textContent.trim()) phoneText.textContent = value;
            }
        };
        if (phone) {
            phone.inputMode = 'numeric';
            phone.maxLength = 11;
            phone.pattern = '09[0-9]{9}';
            phone.title = 'Enter an 11-digit Philippine mobile number starting with 09';
            profile.querySelector('#portal-profile-edit')?.addEventListener('click', () => {
                phone.value = localPhone(phone.value);
            });
            phone.addEventListener('input', () => {
                phone.value = localPhone(phone.value)
                    .replace(/[^0-9]/g, '')
                    .slice(0, 11);
            });
        }
        if (phoneText) {
            displayPhone();
            new MutationObserver(displayPhone).observe(phoneText, {
                childList: true,
                subtree: true,
                characterData: true
            });
        }

        function resetEmail() {
            emailStage = false;
            emailForm.reset();
            clearPasswords(emailForm);
            email.value = current?.email || '';
            email.readOnly = false;
            code.wrap.hidden = true;
            code.input.disabled = true;
            code.input.required = false;
            code.input.value = '';
            emailSubmit.textContent = 'Send code';
            emailHint.textContent =
                'A code will be sent to the email you enter. Your existing email will not change until the code is verified.';
            emailMsg('');
        }
        function display(record) {
            current = record;
            emailText.textContent = record.email || 'No email registered';
            badge.textContent = record.emailVerified ? 'Verified email' : 'Not verified';
            badge.dataset.verified = String(record.emailVerified);
            manage.disabled = false;
            manage.textContent = record.emailVerified ? 'Change email' : 'Verify email';
            const registered = [...profile.querySelectorAll('.portal-profile-grid span')].find(
                (v) => v.textContent.trim() === 'Registered email address'
            );
            if (registered?.nextElementSibling)
                registered.nextElementSibling.textContent = record.email || 'Not provided';
        }
        async function load() {
            const sequence = ++loadSequence;
            manage.disabled = true;
            badge.textContent = 'Checking verification...';
            try {
                const result = await request('security_read');
                if (sequence === loadSequence) display(result.profile);
            } catch (error) {
                if (sequence === loadSequence) {
                    badge.textContent = 'Status unavailable';
                    badge.dataset.verified = 'false';
                    emailText.textContent = 'Reopen My Profile to retry.';
                    manage.disabled = true;
                }
            }
        }
        openProfile.addEventListener('click', load);
        manage.onclick = () => {
            if (busy || !current) return;
            passForm.hidden = true;
            passForm.reset();
            clearPasswords(passForm);
            resetEmail();
            emailForm.hidden = false;
            email.focus();
        };
        emailCancel.onclick = () => {
            if (busy) return;
            resetEmail();
            emailForm.hidden = true;
            manage.focus();
        };
        change.onclick = () => {
            if (busy) return;
            resetEmail();
            emailForm.hidden = true;
            passForm.reset();
            clearPasswords(passForm);
            passMsg('');
            passForm.hidden = false;
            old.focus();
        };
        passCancel.onclick = () => {
            if (busy) return;
            passForm.reset();
            clearPasswords(passForm);
            passForm.hidden = true;
            change.focus();
        };
        emailForm.onsubmit = async (event) => {
            event.preventDefault();
            if (busy || !emailForm.reportValidity()) return;
            const values = {
                email: email.value.trim(),
                current_password: emailPw.value,
                code: code.input.value
            };
            busy = true;
            lock(emailForm, true);
            emailMsg(emailStage ? 'Verifying code...' : 'Sending verification code...');
            try {
                const result = await request(
                    emailStage ? 'email_confirm' : 'email_request',
                    values
                );
                if (emailStage) {
                    display(result.profile);
                    resetEmail();
                    emailForm.hidden = true;
                    badge.textContent = 'Verified email';
                    manage.focus();
                } else {
                    emailStage = true;
                    email.readOnly = true;
                    code.wrap.hidden = false;
                    emailSubmit.textContent = 'Verify email';
                    emailHint.textContent =
                        'Enter the 6-digit code and your current password again. The code expires in 5 minutes.';
                    emailMsg(result.message);
                }
            } catch (error) {
                emailMsg(error.message, true);
            } finally {
                clearPasswords(emailForm);
                lock(emailForm, false);
                code.input.disabled = !emailStage;
                code.input.required = emailStage;
                busy = false;
                if (emailStage && !emailForm.hidden) code.input.focus();
            }
        };
        passForm.onsubmit = async (event) => {
            event.preventDefault();
            if (busy || !passForm.reportValidity()) return;
            if (next.value !== confirm.value) {
                passMsg('The passwords do not match.', true);
                return;
            }
            const values = {
                current_password: old.value,
                new_password: next.value,
                confirmation: confirm.value
            };
            busy = true;
            lock(passForm, true);
            passMsg('Updating password...');
            try {
                const result = await request('password_change', values);
                clearPasswords(passForm);
                alert(result.message);
                location.reload();
            } catch (error) {
                passMsg(error.message, true);
            } finally {
                clearPasswords(passForm);
                lock(passForm, false);
                busy = false;
            }
        };
        profile.addEventListener('cancel', (e) => {
            if (busy) e.preventDefault();
        });
        profile.addEventListener(
            'click',
            (e) => {
                if (busy && e.target.closest('#portal-profile-close,#portal-profile-done')) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                }
            },
            true
        );
        profile.addEventListener('close', () => {
            loadSequence++;
            resetEmail();
            emailForm.hidden = true;
            passForm.reset();
            clearPasswords(passForm);
            passForm.hidden = true;
        });
        return;
    }

    // Signed-out customer recovery. Does not change the existing login or signup handlers.
    const auth = document.querySelector('#auth'),
        recovery = document.querySelector('#auth-recovery'),
        forgot = document.querySelector('#auth-forgot'),
        back = document.querySelector('#auth-recovery-back');
    if (!auth || !authForm || !recovery || !forgot || !back) return;
    for (const child of [...recovery.children]) if (child !== back) child.remove();
    const intro = node(
        'p',
        'rems-security-hint',
        'For customer accounts with a verified email. Staff and administrators must contact their authorized administrator.'
    );
    const form = node('form', 'rems-security-form');
    const username = field(form, 'Username', 'username', 'text', {
        maxLength: 32,
        pattern: '[A-Za-z0-9._-]{3,32}',
        autocomplete: 'username'
    }).input;
    const email = field(form, 'Verified email address', 'email', 'email', {
        maxLength: 150,
        autocomplete: 'email'
    }).input;
    const verify = field(form, 'Recovery code', 'code', 'text', codeOptions);
    const next = field(form, 'New password', 'new_password', 'password', newOptions);
    const confirm = field(form, 'Confirm new password', 'confirmation', 'password', newOptions);
    const hint = node(
        'p',
        'rems-security-hint',
        'Use the email that you previously verified in My Profile.'
    );
    form.append(hint);
    const message = feedback(form),
        controls = node('div', 'rems-security-actions');
    const restart = btn('Start over');
    restart.hidden = true;
    const submit = btn('Send recovery code', 'submit', 'primary');
    controls.append(restart, submit);
    form.append(controls);
    recovery.prepend(intro, form);
    let stage = false,
        busy = false;
    function setStage(value) {
        stage = value;
        username.readOnly = value;
        email.readOnly = value;
        for (const f of [verify, next, confirm]) {
            f.wrap.hidden = !value;
            f.input.disabled = !value;
            f.input.required = value;
            if (!value) f.input.value = '';
        }
        restart.hidden = !value;
        submit.textContent = value ? 'Reset password' : 'Send recovery code';
        hint.textContent = value
            ? 'Enter the code from your email and choose a new password (at least 12 characters).'
            : 'Use the email that you previously verified in My Profile.';
    }
    function reset() {
        form.reset();
        clearPasswords(form);
        setStage(false);
        message('');
    }
    reset();
    forgot.addEventListener('click', () => {
        if (busy) return;
        reset();
        username.value = authForm.elements.username?.value || '';
        username.focus();
    });
    restart.onclick = () => {
        if (busy) return;
        setStage(false);
        clearPasswords(form);
        message('');
        username.focus();
    };
    form.onsubmit = async (e) => {
        e.preventDefault();
        if (busy || !form.reportValidity()) return;
        if (auth.dataset.unavailable === 'true') {
            message('Sign-in is temporarily unavailable.', true);
            return;
        }
        if (stage && next.input.value !== confirm.input.value) {
            message('The passwords do not match.', true);
            return;
        }
        const values = {
            username: username.value.trim(),
            email: email.value.trim(),
            code: verify.input.value,
            new_password: next.input.value,
            confirmation: confirm.input.value
        };
        busy = true;
        lock(form, true);
        back.disabled = true;
        message(stage ? 'Resetting password...' : 'Requesting recovery code...');
        try {
            const result = await request(stage ? 'recovery_confirm' : 'recovery_request', values);
            if (stage) {
                clearPasswords(form);
                alert(result.message);
                location.reload();
            } else {
                setStage(true);
                message(result.message);
            }
        } catch (error) {
            message(error.message, true);
        } finally {
            lock(form, false);
            setStage(stage);
            clearPasswords(form);
            back.disabled = false;
            busy = false;
            if (stage) verify.input.focus();
        }
    };
    auth.addEventListener('cancel', (e) => {
        if (busy) e.preventDefault();
    });
    auth.addEventListener(
        'click',
        (e) => {
            if (busy && e.target.closest('.close,#auth-recovery-back')) {
                e.preventDefault();
                e.stopImmediatePropagation();
            }
        },
        true
    );
    auth.addEventListener('close', () => {
        if (!busy) reset();
    });
    back.addEventListener('click', () => {
        if (!busy) reset();
    });
})();
