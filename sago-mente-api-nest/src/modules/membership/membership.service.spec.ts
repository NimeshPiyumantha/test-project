import {
  MembershipService,
  genderLetter,
  resolveCountryIso2,
} from './membership.service';

function make(seq: number, industryCode: string | null = 'MFG') {
  const counters = { nextSequence: jest.fn().mockResolvedValue(seq) };
  const industries = {
    getIndustryCode: jest.fn().mockResolvedValue(industryCode),
  };
  return {
    service: new MembershipService(counters as never, industries as never),
    counters,
    industries,
  };
}

describe('membership pure helpers', () => {
  it('genderLetter maps known genders and defaults to X', () => {
    expect(genderLetter('Male')).toBe('M');
    expect(genderLetter('Female')).toBe('F');
    expect(genderLetter('Non-binary')).toBe('N');
    expect(genderLetter('Prefer not to say')).toBe('D');
    expect(genderLetter('unknown')).toBe('X');
    expect(genderLetter(null)).toBe('X');
  });

  it('resolveCountryIso2 prefers nationality, falls back to dial code, then XX', () => {
    expect(resolveCountryIso2({ nationality: 'Sri Lanka' })).toBe('LK');
    expect(resolveCountryIso2({ nationality: 'sri lanka' })).toBe('LK');
    expect(resolveCountryIso2({ dialCode: '+94' })).toBe('LK');
    expect(resolveCountryIso2({ nationality: 'Nowhere' })).toBe('XX');
    expect(resolveCountryIso2({})).toBe('XX');
  });
});

describe('MembershipService.generateMembershipNo', () => {
  it('provider individual → gender suffix, zero-padded sequence', async () => {
    const { service, counters } = make(301);
    const no = await service.generateMembershipNo({
      role: 'PV',
      nationality: 'Sri Lanka',
      isOrganisation: false,
      gender: 'Male',
    });
    expect(no).toBe('LK-PV-00301-M');
    expect(counters.nextSequence).toHaveBeenCalledWith('membership-PV');
  });

  it('provider organisation → OG suffix, no industry lookup', async () => {
    const { service, industries } = make(5);
    const no = await service.generateMembershipNo({
      role: 'PV',
      nationality: 'Sri Lanka',
      isOrganisation: true,
    });
    expect(no).toBe('LK-PV-00005-OG');
    expect(industries.getIndustryCode).not.toHaveBeenCalled();
  });

  it('organisation user → industry code suffix', async () => {
    const { service } = make(42, 'MFG');
    const no = await service.generateMembershipNo({
      role: 'UR',
      nationality: 'Sri Lanka',
      isOrganisation: true,
      industryId: 'ind1',
    });
    expect(no).toBe('LK-UR-00042-MFG');
  });

  it('organisation user with no industry code → OG', async () => {
    const { service } = make(42, null);
    const no = await service.generateMembershipNo({
      role: 'UR',
      nationality: 'Sri Lanka',
      isOrganisation: true,
      industryId: 'ind1',
    });
    expect(no).toBe('LK-UR-00042-OG');
  });

  it('individual user → gender suffix; unresolved country → XX', async () => {
    const { service } = make(7);
    const no = await service.generateMembershipNo({
      role: 'UR',
      nationality: 'Nowhere',
      isOrganisation: false,
      gender: 'Female',
    });
    expect(no).toBe('XX-UR-00007-F');
  });
});
