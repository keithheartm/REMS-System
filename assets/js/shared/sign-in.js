/* Public authentication dialog behavior for login, administrator setup and customer registration. */

const auth = document.querySelector('#auth');
const form = document.querySelector('#auth-form');
const title = document.querySelector('#auth-title');
const intro = document.querySelector('#auth-intro');
const submit = document.querySelector('#auth-submit');
const error = document.querySelector('#auth-error');
const forgot = document.querySelector('#auth-forgot');
const recovery = document.querySelector('#auth-recovery');
const back = document.querySelector('#auth-recovery-back');
const confirmation = form.elements.confirmation;
let busy = false;
// REMS_SIGNUP_EMAIL_VERIFICATION_V2
const signupOtpFields = document.querySelector('#signup-otp-fields');
const signupOtpInput = form.elements.signup_otp;
const signupOtpButton = document.querySelector('#signup-send-otp');
const signupOtpStatus = document.querySelector('#signup-otp-status');
const isSignup = () => form.elements.action.value === 'customer_signup';
let otpSequence = 0;

function clearSignupOtp() {
    otpSequence++;
    signupOtpInput.value = '';
    signupOtpStatus.textContent = '';
    signupOtpButton.textContent = 'Send code';
}

for (const field of [form.elements.username, form.elements.email, form.elements.confirm_email]) {
    field.addEventListener('input', () => {
        if (isSignup()) clearSignupOtp();
    });
}
signupOtpInput.addEventListener('input', () => {
    signupOtpInput.value = signupOtpInput.value.replace(/[^0-9]/g, '').slice(0, 6);
});
signupOtpButton.addEventListener('click', async () => {
    if (!isSignup() || busy || auth.dataset.unavailable === 'true') return;
    const username = form.elements.username.value.trim();
    const email = form.elements.email.value.trim().toLowerCase();
    const confirmEmail = form.elements.confirm_email.value.trim().toLowerCase();
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
        signupOtpStatus.textContent = 'Enter a valid username first (3-32 characters).';
        form.elements.username.focus();
        return;
    }
    if (!email || !form.elements.email.checkValidity() || email !== confirmEmail) {
        signupOtpStatus.textContent = 'Enter and confirm a valid email address first.';
        form.elements.email.focus();
        return;
    }
    const sequence = ++otpSequence;
    const payload = new FormData();
    payload.set('action', 'customer_signup_otp');
    payload.set('csrf', form.elements.csrf.value);
    payload.set('username', username);
    payload.set('email', email);
    busy = true;
    submit.disabled = true;
    signupOtpButton.disabled = true;
    signupOtpInput.value = '';
    signupOtpStatus.textContent = 'Sending verification code...';
    try {
        const response = await fetch(location.pathname, { method: 'POST', body: payload });
        const result = await response.json();
        if (sequence !== otpSequence || !isSignup() || !auth.open) return;
        if (!response.ok)
            throw new Error(result.message || 'Could not send the verification code.');
        signupOtpStatus.textContent = result.message || 'Code sent. Check your inbox or Spam.';
        signupOtpButton.textContent = 'Resend code';
        signupOtpInput.focus();
    } catch (requestError) {
        if (sequence === otpSequence && isSignup() && auth.open) {
            signupOtpStatus.textContent =
                requestError.message || 'Could not send the verification code.';
        }
    } finally {
        busy = false;
        submit.disabled = auth.dataset.unavailable === 'true';
        signupOtpButton.disabled = !isSignup() || auth.dataset.unavailable === 'true';
    }
});

// Switches the public authentication dialog between sign-in, setup and customer registration modes.
function openAuth(mode) {
    const signup = mode === 'customer_signup';

    auth.classList.toggle('signup-mode', signup);

    clearSignupOtp();
    signupOtpFields.hidden = !signup;
    signupOtpInput.disabled = !signup;
    signupOtpInput.required = signup;
    signupOtpButton.disabled = !signup || busy || auth.dataset.unavailable === 'true';

    const agreements = document.querySelector('#signup-agreements');

    agreements.hidden = !signup;

    for (const field of agreements.querySelectorAll('input')) {
        field.disabled = !signup;
        field.required = signup;
        field.checked = false;
    }
    const setup = mode === 'setup';
    const newAccount = setup || signup;
    const recovering = mode === 'recovery';
    form.hidden = recovering;
    document.querySelector('#auth-links').hidden = recovering;
    forgot.hidden = mode !== 'login';
    const adminSetup = document.querySelector('#admin-setup-link');
    if (adminSetup) adminSetup.hidden = mode !== 'login';
    document.querySelector('#customer-auth-toggle').textContent = newAccount
        ? 'Back to Sign In'
        : 'Create account';
    document.querySelector('#customer-signup-fields').hidden = !signup;
    for (const field of document.querySelectorAll('#customer-signup-fields input')) {
        field.disabled = !signup;
        field.required = signup && field.name !== 'middle_name';
    }
    recovery.hidden = !recovering;
    document.querySelector('#password-confirmation').hidden = !newAccount;
    confirmation.disabled = !newAccount;
    confirmation.required = newAccount;
    confirmation.value = '';
    form.elements.password.value = '';
    form.elements.password.autocomplete = newAccount ? 'new-password' : 'current-password';
    form.elements.password.minLength = newAccount ? 12 : 1;
    form.elements.action.value = mode;
    submit.textContent = setup
        ? 'Create Admin Account'
        : signup
          ? 'Create Customer Account'
          : 'Sign In';
    submit.disabled = auth.dataset.unavailable === 'true';
    error.textContent = submit.disabled
        ? 'Sign-in is temporarily unavailable. Check the Laragon PHP logs.'
        : '';
    title.textContent = setup
        ? 'Create Admin Account'
        : signup
          ? 'Create Customer Account'
          : recovering
            ? 'Forgot your password?'
            : 'Welcome Back!';
    intro.textContent = signup
        ? 'Complete your information to create your account.'
        : newAccount
          ? 'Choose a username and a password with at least 12 characters.'
          : recovering
            ? 'Need help signing in?'
            : 'Sign in to your account to continue.';
    if (!auth.open) auth.showModal();
    (recovering ? back : form.elements.username).focus();
}

document.querySelectorAll('[data-auth]').forEach((button) => {
    button.addEventListener('click', () => openAuth(button.dataset.auth));
});
auth.querySelector('.close').addEventListener('click', () => auth.close());
forgot.addEventListener('click', () => openAuth('recovery'));
back.addEventListener('click', () => openAuth('login'));
document
    .querySelector('#customer-auth-toggle')
    .addEventListener('click', () =>
        openAuth(form.elements.action.value === 'login' ? 'customer_signup' : 'login')
    );
auth.addEventListener('close', () => {
    form.reset();
    clearSignupOtp();
});

// Send the selected authentication action, display server validation errors and reload on success.
form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || submit.disabled || form.hidden) return;
    if (form.elements.action.value === 'customer_signup') {
        const email = form.elements.email.value.trim().toLowerCase();
        const confirmEmail = form.elements.confirm_email.value.trim().toLowerCase();

        if (email !== confirmEmail) {
            error.textContent = 'Email addresses do not match.';
            form.elements.confirm_email.focus();
            return;
        }
    }

    if (!confirmation.disabled && form.elements.password.value !== confirmation.value) {
        error.textContent = 'Passwords do not match.';
        confirmation.focus();
        return;
    }

    busy = true;
    submit.disabled = true;
    error.textContent = '';
    try {
        const response = await fetch(location.pathname, {
            method: 'POST',
            body: new FormData(form)
        });
        if (response.ok) {
            location.reload();
            return;
        }
        const result = await response.json();
        error.textContent = result.message;
    } catch {
        error.textContent = 'Could not reach the server. Check Laragon and try again.';
    } finally {
        busy = false;
        submit.disabled = auth.dataset.unavailable === 'true';
    }
});

// Show password requirement only during customer signup.
(() => {
    const hint = document.querySelector('#password-requirement');
    const authForm = hint?.closest('form');

    if (!authForm) return;

    const syncHint = () => {
        hint.style.display =
            authForm.elements.action.value === 'customer_signup' ? 'block' : 'none';
    };

    const observer = new MutationObserver(syncHint);

    observer.observe(authForm.elements.action, {
        attributes: true,
        attributeFilter: ['value']
    });

    syncHint();
})();

// Restrict customer registration mobile number.
(() => {
    const phone = document.querySelector('#customer-signup-fields input[name="phone"]');

    if (!phone) return;

    phone.addEventListener('input', () => {
        phone.value = phone.value.replace(/[^0-9]/g, '').slice(0, 11);
    });
})();

// Registration policy previews.
(() => {
    const dialog = document.querySelector('#signup-policy-dialog');
    const title = document.querySelector('#signup-policy-title');
    const content = document.querySelector('#signup-policy-content');

    if (!dialog) return;

    const policies = {
        privacy: {
            title: 'Privacy Policy',
            paragraphs: [
                'Your account information is collected to manage your customer account, pet records, bookings and reservations.',
                'Your registered contact information may be used to communicate with you about your transactions and appointments.',
                'Contact the shop to request corrections to your personal information or ask about how your information is handled.'
            ]
        },
        terms: {
            title: 'Terms and Conditions',
            paragraphs: [
                'Customers must provide accurate account and pet information.',
                'Customers must be the owner or authorized caretaker of the pets they register.',
                'Bookings are subject to shop availability and confirmation.',
                'Applicable service charges and booking conditions will be presented before confirmation.'
            ]
        }
    };

    document.querySelectorAll('[data-signup-policy]').forEach((button) => {
        button.addEventListener('click', () => {
            const policy = policies[button.dataset.signupPolicy];

            if (!policy) return;

            title.textContent = policy.title;

            content.replaceChildren(
                ...policy.paragraphs.map((text) => {
                    const p = document.createElement('p');
                    p.textContent = text;
                    return p;
                })
            );

            dialog.showModal();
        });
    });

    document.querySelector('#signup-policy-close').addEventListener('click', () => dialog.close());
})();
