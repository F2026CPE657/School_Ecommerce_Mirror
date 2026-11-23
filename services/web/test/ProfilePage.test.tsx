// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthRequestError } from '../src/auth-api.ts';
import type { User } from '../src/auth-api.ts';
import type { SavedAddress } from '../src/checkout-api.ts';
import type { AddressInput, ProfileApi } from '../src/profile-api.ts';
import { ProfilePage } from '../src/ProfilePage.tsx';

afterEach(cleanup);

const ADA: User = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'ada@example.com',
  displayName: 'Ada',
  emailVerified: true,
  contactPhone: null,
  createdAt: '2026-11-03T12:00:00Z',
};

const HOME: SavedAddress = {
  id: 'a1',
  line1: '12 Orchard Lane',
  line2: null,
  city: 'Springfield',
  region: 'IL',
  postalCode: '62704',
  country: 'US',
  isDefault: true,
};

/** An Auth service in memory. */
function memoryProfile({
  verified = true,
  addresses = [HOME],
}: { verified?: boolean; addresses?: SavedAddress[] } = {}) {
  let user = { ...ADA, emailVerified: verified };
  let list = addresses.map((a) => ({ ...a }));
  let next = 2;
  const blocked = () => {
    if (!user.emailVerified)
      throw new AuthRequestError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email address to manage your profile.');
  };
  const setDefault = (id: string) => (list = list.map((a) => ({ ...a, isDefault: a.id === id })));
  const api: ProfileApi = {
    getProfile: vi.fn(async () => (blocked(), user)),
    updateProfile: vi.fn(async (changes) => {
      blocked();
      user = {
        ...user,
        ...changes,
        contactPhone: changes.contactPhone === undefined ? user.contactPhone : changes.contactPhone,
      };
      return user;
    }),
    // Like Auth: the addresses need a sign-in, not a verified email.
    listAddresses: vi.fn(async () => list.map((a) => ({ ...a }))),
    addAddress: vi.fn(async (input: AddressInput) => {
      const a: SavedAddress = { ...input, id: `a${next++}`, isDefault: Boolean(input.isDefault) };
      list.push(a);
      if (a.isDefault) setDefault(a.id);
      return a;
    }),
    updateAddress: vi.fn(async (id, changes) => {
      list = list.map((a) => (a.id === id ? { ...a, ...changes, isDefault: changes.isDefault ?? a.isDefault } : a));
      if (changes.isDefault) setDefault(id);
      return list.find((a) => a.id === id)!;
    }),
    deleteAddress: vi.fn(async (id) => void (list = list.filter((a) => a.id !== id))),
    verifyEmail: vi.fn(async (token: string) => {
      if (token !== 'good-token')
        throw new AuthRequestError(400, 'ONE_TIME_TOKEN_INVALID', "That verification code isn't valid.");
      user = { ...user, emailVerified: true };
    }),
    resendVerification: vi.fn(async () =>
      user.emailVerified
        ? { status: 'verified' as const }
        : { status: 'sent' as const, expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    ),
  };
  return api;
}

function renderProfile(api: ProfileApi) {
  const onUserChange = vi.fn();
  render(<ProfilePage api={api} email="ada@example.com" onUserChange={onUserChange} />);
  return onUserChange;
}

function details() {
  return screen.getByRole('region', { name: 'Account details' });
}

function addressesSection() {
  return screen.getByRole('region', { name: 'Saved addresses' });
}

function type(label: string, value: string, within_: Pick<typeof screen, 'getByLabelText'> = screen) {
  fireEvent.change(within_.getByLabelText(label), { target: { value } });
}

describe('account details', () => {
  it('shows the profile', async () => {
    renderProfile(memoryProfile());

    expect(await screen.findByText('ada@example.com')).toBeTruthy();
    const d = details();
    expect(within(d).getByText('Ada')).toBeTruthy();
    expect(within(d).getByText('Verified')).toBeTruthy();
    expect(within(d).getByText('Not set')).toBeTruthy();
    expect(within(d).getByText(/2026/)).toBeTruthy();
  });

  it('edits the name and phone, and tells the rest of the site', async () => {
    const api = memoryProfile();
    const onUserChange = renderProfile(api);
    await screen.findByText('ada@example.com');

    fireEvent.click(within(details()).getByRole('button', { name: 'Edit' }));
    type('Name', '  Ada Lovelace ');
    type('Phone (optional)', '+1 (256) 555-0142');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Your details have been saved.')).toBeTruthy();
    expect(api.updateProfile).toHaveBeenCalledWith({ displayName: 'Ada Lovelace', contactPhone: '+1 (256) 555-0142' });
    expect(within(details()).getByText('Ada Lovelace')).toBeTruthy();
    expect(within(details()).getByText('+1 (256) 555-0142')).toBeTruthy();
    expect(onUserChange).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'Ada Lovelace' }));
  });

  it('clears the phone when it is emptied', async () => {
    const api = memoryProfile();
    renderProfile(api);
    await screen.findByText('ada@example.com');
    fireEvent.click(within(details()).getByRole('button', { name: 'Edit' }));

    type('Phone (optional)', '   ');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await screen.findByText('Your details have been saved.');
    expect(api.updateProfile).toHaveBeenCalledWith({ displayName: 'Ada', contactPhone: null });
  });

  it('checks the name and phone before saving, and shows the email as fixed', async () => {
    const api = memoryProfile();
    renderProfile(api);
    await screen.findByText('ada@example.com');
    fireEvent.click(within(details()).getByRole('button', { name: 'Edit' }));

    expect(screen.getByText("Your email address can't be changed.")).toBeTruthy();
    type('Name', ' ');
    type('Phone (optional)', 'call me');

    expect(screen.getByText('Enter your name.')).toBeTruthy();
    expect(screen.getByText(/Enter a phone number/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.updateProfile).not.toHaveBeenCalled();
  });

  it('cancels without saving', async () => {
    const api = memoryProfile();
    renderProfile(api);
    await screen.findByText('ada@example.com');
    fireEvent.click(within(details()).getByRole('button', { name: 'Edit' }));
    type('Name', 'Someone else');

    fireEvent.click(within(details()).getByRole('button', { name: 'Cancel' }));

    expect(within(details()).getByText('Ada')).toBeTruthy();
    expect(api.updateProfile).not.toHaveBeenCalled();
  });
});

describe('saved addresses', () => {
  it('lists them, default marked', async () => {
    renderProfile(memoryProfile());

    const list = await screen.findByText(/12 Orchard Lane/);
    expect(list.textContent).toContain('Default');
  });

  it('adds an address, checking it first', async () => {
    const api = memoryProfile();
    renderProfile(api);
    await screen.findByText(/12 Orchard Lane/);

    fireEvent.click(within(addressesSection()).getByRole('button', { name: 'Add address' }));
    const form = screen.getByRole('form', { name: 'New address' });
    type('Address', '9 Elm St', within(form));
    type('City', 'Toronto', within(form));
    type('State / province', 'ON', within(form));
    fireEvent.change(within(form).getByLabelText('Country'), { target: { value: 'CA' } });
    type('Postal code', '62704', within(form));
    fireEvent.click(within(form).getByRole('button', { name: 'Save address' }));
    expect(within(form).getByText(/valid postal code/)).toBeTruthy();
    expect(api.addAddress).not.toHaveBeenCalled();

    type('Postal code', 'M5V 2T6', within(form));
    fireEvent.click(within(form).getByRole('button', { name: 'Save address' }));

    expect(await screen.findByText(/9 Elm St, Toronto, ON M5V 2T6, CA/)).toBeTruthy();
    expect(api.addAddress).toHaveBeenCalledWith({
      line1: '9 Elm St',
      line2: null,
      city: 'Toronto',
      region: 'ON',
      postalCode: 'M5V 2T6',
      country: 'CA',
      isDefault: false,
    });
  });

  it('shows the service’s field error under the field', async () => {
    const api = memoryProfile();
    api.addAddress = vi.fn(async () => {
      throw new AuthRequestError(400, 'VALIDATION_ERROR', 'Please fix the highlighted fields.', {
        region: 'must be at most 100 characters',
      });
    });
    renderProfile(api);
    await screen.findByText(/12 Orchard Lane/);
    fireEvent.click(within(addressesSection()).getByRole('button', { name: 'Add address' }));
    const form = screen.getByRole('form', { name: 'New address' });
    type('Address', '9 Elm St', within(form));
    type('City', 'Springfield', within(form));
    type('State / province', 'IL', within(form));
    type('Postal code', '62704', within(form));

    fireEvent.click(within(form).getByRole('button', { name: 'Save address' }));

    expect(await within(form).findByText('must be at most 100 characters')).toBeTruthy();
    expect(within(form).getByLabelText('State / province').getAttribute('aria-invalid')).toBe('true');
  });

  it('edits an address', async () => {
    const api = memoryProfile();
    renderProfile(api);
    await screen.findByText(/12 Orchard Lane/);

    fireEvent.click(screen.getByRole('button', { name: 'Edit 12 Orchard Lane' }));
    const form = screen.getByRole('form', { name: 'Edit address' });
    expect((within(form).getByLabelText('City') as HTMLInputElement).value).toBe('Springfield');
    type('Apartment, suite, etc. (optional)', 'Apt 4', within(form));
    fireEvent.click(within(form).getByRole('button', { name: 'Save address' }));

    expect(await screen.findByText(/12 Orchard Lane, Apt 4, Springfield/)).toBeTruthy();
    expect(api.updateAddress).toHaveBeenCalledWith('a1', expect.objectContaining({ line2: 'Apt 4' }));
  });

  it('makes another address the default', async () => {
    const api = memoryProfile({ addresses: [HOME, { ...HOME, id: 'a9', line1: '9 Elm St', isDefault: false }] });
    renderProfile(api);
    await screen.findByText(/9 Elm St/);

    fireEvent.click(screen.getByRole('button', { name: 'Make default' }));

    await waitFor(() => expect(screen.getByText(/9 Elm St/).textContent).toContain('Default'));
    expect(screen.getByText(/12 Orchard Lane/).textContent).not.toContain('Default');
    expect(api.updateAddress).toHaveBeenCalledWith('a9', { isDefault: true });
  });

  it('deletes an address only after confirming', async () => {
    const api = memoryProfile();
    renderProfile(api);
    await screen.findByText(/12 Orchard Lane/);

    fireEvent.click(screen.getByRole('button', { name: 'Delete 12 Orchard Lane' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(api.deleteAddress).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete 12 Orchard Lane' }));
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Confirm delete' })).getByRole('button', { name: 'Delete' }),
    );

    expect(await screen.findByText("You haven't saved any addresses yet.")).toBeTruthy();
    expect(api.deleteAddress).toHaveBeenCalledWith('a1');
  });

  it('makes the first address the default', async () => {
    renderProfile(memoryProfile({ addresses: [] }));
    await screen.findByText("You haven't saved any addresses yet.");

    fireEvent.click(screen.getByRole('button', { name: 'Add address' }));

    expect((screen.getByLabelText('Use as my default address') as HTMLInputElement).checked).toBe(true);
  });
});

describe('an unverified email', () => {
  it('asks to verify first, then shows the profile', async () => {
    const api = memoryProfile({ verified: false });
    renderProfile(api);

    expect(await screen.findByRole('heading', { name: 'Verify your email address' })).toBeTruthy();
    // The saved addresses don't need it.
    expect(await screen.findByText(/12 Orchard Lane/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I already have a code' }));
    type('Verification code from the email', 'wrong');
    fireEvent.click(screen.getByRole('button', { name: 'Verify email' }));
    expect(await screen.findByText(/isn't valid/)).toBeTruthy();

    type('Verification code from the email', ' good-token ');
    fireEvent.click(screen.getByRole('button', { name: 'Verify email' }));

    expect(await screen.findByRole('region', { name: 'Account details' })).toBeTruthy();
    expect(api.verifyEmail).toHaveBeenLastCalledWith('good-token');
  });
});

describe('sending a verification code', () => {
  it('starts with Send code, then asks for the code and offers a resend after a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = memoryProfile({ verified: false });
      renderProfile(api);

      fireEvent.click(await screen.findByRole('button', { name: 'Send code' }));

      expect((await screen.findByRole('status')).textContent).toMatch(
        /sent a new code to ada@example.com\. It works for 24 hours/,
      );
      expect(api.resendVerification).toHaveBeenCalledTimes(1);
      const resend = screen.getByRole('button', { name: /Resend code in \d+s/ }) as HTMLButtonElement;
      expect(resend.disabled).toBe(true);

      await act(() => vi.advanceTimersByTimeAsync(61_000));
      fireEvent.click(screen.getByRole('button', { name: 'Resend code' }));
      await waitFor(() => expect(api.resendVerification).toHaveBeenCalledTimes(2));

      type('Verification code from the email', 'good-token');
      fireEvent.click(screen.getByRole('button', { name: 'Verify email' }));
      expect(await screen.findByRole('region', { name: 'Account details' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a code went out moments ago when Auth asks to wait', async () => {
    const api = memoryProfile({ verified: false });
    api.resendVerification = vi.fn(async () => ({ status: 'wait' as const, seconds: 30 }));
    renderProfile(api);

    fireEvent.click(await screen.findByRole('button', { name: 'Send code' }));

    expect((await screen.findByRole('status')).textContent).toMatch(/moments ago/);
    expect(screen.getByRole('button', { name: /Resend code in (2[89]|30)s/ })).toBeTruthy();
  });

  it('shows the profile if the email turns out to be verified already', async () => {
    const api = memoryProfile({ verified: false });
    api.resendVerification = vi.fn(async () => {
      await api.verifyEmail('good-token');
      return { status: 'verified' as const };
    });
    renderProfile(api);

    fireEvent.click(await screen.findByRole('button', { name: 'Send code' }));

    expect(await screen.findByRole('region', { name: 'Account details' })).toBeTruthy();
  });

  it('reports a failure to send', async () => {
    const api = memoryProfile({ verified: false });
    api.resendVerification = vi.fn(async () => {
      throw new AuthRequestError(0, undefined, "Couldn't reach the server.");
    });
    renderProfile(api);

    fireEvent.click(await screen.findByRole('button', { name: 'Send code' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't reach the server/);
    expect(screen.getByRole('button', { name: 'Send code' })).toBeTruthy();
  });
});

describe('loading', () => {
  it('offers to retry when the profile fails to load', async () => {
    const api = memoryProfile();
    let fail = true;
    const real = api.getProfile;
    api.getProfile = async () => {
      if (fail) throw new AuthRequestError(503, 'SERVICE_UNAVAILABLE', 'Your account is having trouble right now.');
      return real();
    };
    renderProfile(api);

    expect((await screen.findByRole('alert')).textContent).toMatch(/trouble/);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('ada@example.com')).toBeTruthy();
  });
});
