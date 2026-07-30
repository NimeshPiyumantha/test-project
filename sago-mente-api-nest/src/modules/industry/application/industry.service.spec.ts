import { IndustryService } from './industry.service';

function query(result: unknown) {
  const q: Record<string, unknown> = {};
  q.sort = () => q;
  q.lean = () => Promise.resolve(result);
  return q;
}

function modelMock(overrides: Record<string, unknown> = {}) {
  return {
    findOne: jest.fn().mockResolvedValue(null),
    findById: jest.fn().mockResolvedValue(null),
    find: jest.fn().mockReturnValue(query([])),
    exists: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockImplementation((doc) => Promise.resolve({ _id: 'new', ...doc })),
    findByIdAndDelete: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

/** connection.collection('providers').countDocuments(...) */
function connectionMock(providerCount: number) {
  const countDocuments = jest.fn().mockResolvedValue(providerCount);
  return {
    mock: { collection: jest.fn().mockReturnValue({ countDocuments }) },
    countDocuments,
  };
}

function svc(model: Record<string, unknown>, providerCount = 0) {
  const conn = connectionMock(providerCount);
  return {
    service: new IndustryService(model as never, conn.mock as never),
    conn,
  };
}

describe('IndustryService', () => {
  it('createIndustry rejects a duplicate name with 409', async () => {
    const { service } = svc(
      modelMock({ findOne: jest.fn().mockResolvedValue({ _id: 'x' }) }),
    );
    await expect(service.createIndustry({ name: 'Health' })).rejects.toMatchObject({
      statusCode: 409,
      message: 'Industry already exists',
    });
  });

  it('createIndustry persists trimmed name, defaults displayOrder to 0', async () => {
    const model = modelMock();
    const { service } = svc(model);
    await service.createIndustry({ name: '  Manufacturing  ' });
    expect(model.create).toHaveBeenCalledWith({
      name: 'Manufacturing',
      displayOrder: 0,
    });
  });

  it('updateIndustry 404s when missing', async () => {
    const { service } = svc(modelMock());
    await expect(
      service.updateIndustry('x', { name: 'y' }),
    ).rejects.toMatchObject({ statusCode: 404, message: 'Industry not found' });
  });

  it('deleteIndustry refuses when providers still reference it', async () => {
    const model = modelMock({ findById: jest.fn().mockResolvedValue({ _id: 'i1' }) });
    const { service, conn } = svc(model, 2);
    await expect(service.deleteIndustry('507f1f77bcf86cd799439011')).rejects.toMatchObject({
      statusCode: 409,
      message: 'Cannot delete an industry that providers still use',
    });
    expect(conn.mock.collection).toHaveBeenCalledWith('providers');
  });

  it('deleteIndustry proceeds when no providers reference it', async () => {
    const model = modelMock({ findById: jest.fn().mockResolvedValue({ _id: 'i1' }) });
    const { service } = svc(model, 0);
    await service.deleteIndustry('507f1f77bcf86cd799439011');
    expect(model.findByIdAndDelete).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
  });

  it('resolveIndustryInput throws on an unknown name; the lenient variant returns null', async () => {
    const model = modelMock({ findOne: jest.fn().mockResolvedValue(null) });
    const { service } = svc(model);
    await expect(service.resolveIndustryInput('Nope')).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(service.resolveKnownIndustryInput('Nope')).resolves.toBeNull();
  });

  it('resolveIndustryInput returns null for empty input', async () => {
    const { service } = svc(modelMock());
    await expect(service.resolveIndustryInput('  ')).resolves.toBeNull();
    await expect(service.resolveIndustryInput(null)).resolves.toBeNull();
  });
});
