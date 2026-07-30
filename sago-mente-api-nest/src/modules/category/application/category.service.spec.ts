import { CategoryService } from './category.service';

/**
 * A chainable query stub that is ALSO thenable — mongoose's findById is used
 * both as `await findById(id)` and `findById(id).lean()`, so the stub must
 * support both `await` and `.lean()/.sort()/.select()`.
 */
function query(result: unknown) {
  const q: Record<string, unknown> = {};
  q.sort = () => q;
  q.select = () => q;
  q.lean = () => Promise.resolve(result);
  q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(res, rej);
  return q;
}

function modelMock(overrides: Record<string, unknown> = {}) {
  return {
    findOne: jest.fn().mockResolvedValue(null),
    findById: jest.fn().mockReturnValue(query(null)),
    find: jest.fn().mockReturnValue(query([])),
    create: jest.fn().mockImplementation((doc) => Promise.resolve({ _id: 'new', ...doc })),
    countDocuments: jest.fn().mockResolvedValue(0),
    findByIdAndDelete: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function svc(model: Record<string, unknown>) {
  return new CategoryService(model as never);
}

describe('CategoryService', () => {
  it('createCategory rejects a duplicate name with 409', async () => {
    const s = svc(modelMock({ findOne: jest.fn().mockResolvedValue({ _id: 'x' }) }));
    await expect(s.createCategory({ name: 'Coaching' })).rejects.toMatchObject({
      statusCode: 409,
      message: 'Category already exists',
    });
  });

  it('createCategory rejects a missing parent with 400', async () => {
    const model = modelMock({
      findOne: jest.fn().mockResolvedValue(null),
      findById: jest.fn().mockResolvedValue(null),
    });
    await expect(
      svc(model).createCategory({ name: 'Sub', parentID: 'p1' }),
    ).rejects.toMatchObject({ statusCode: 400, message: 'Parent category not found' });
  });

  it('createCategory persists with a trimmed name and null parent by default', async () => {
    const model = modelMock();
    await svc(model).createCategory({ name: '  Coaching  ' });
    expect(model.create).toHaveBeenCalledWith({
      name: 'Coaching',
      parentID: null,
    });
  });

  it('providerCreateSubCategory requires an existing parent', async () => {
    const model = modelMock({ findById: jest.fn().mockResolvedValue(null) });
    await expect(
      svc(model).providerCreateSubCategory({ name: 'Sub', parentID: 'p1' }),
    ).rejects.toMatchObject({ statusCode: 400, message: 'Parent category not found' });
  });

  it('updateCategory 404s when the category is missing', async () => {
    await expect(
      svc(modelMock()).updateCategory('x', { name: 'y' }),
    ).rejects.toMatchObject({ statusCode: 404, message: 'Category not found' });
  });

  it('updateCategory rejects a category becoming its own parent', async () => {
    const doc = { set: jest.fn(), save: jest.fn() };
    const model = modelMock({ findById: jest.fn().mockResolvedValue(doc) });
    await expect(
      svc(model).updateCategory('id1', { parentID: 'id1' }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'A category cannot be its own parent',
    });
  });

  it('deleteCategory refuses when children exist', async () => {
    const model = modelMock({
      findById: jest.fn().mockResolvedValue({ _id: 'p' }),
      countDocuments: jest.fn().mockResolvedValue(3),
    });
    await expect(svc(model).deleteCategory('p')).rejects.toMatchObject({
      statusCode: 409,
      message: 'Cannot delete a category that has child categories',
    });
  });

  it('getCategoryById 404s and otherwise maps a DTO with children', async () => {
    const missing = svc(modelMock());
    await expect(missing.getCategoryById('x')).rejects.toMatchObject({
      statusCode: 404,
    });

    const model = modelMock({
      findById: jest
        .fn()
        .mockReturnValue(query({ _id: 'p1', name: 'Parent', parentID: null, isActive: true })),
      find: jest
        .fn()
        .mockReturnValue(query([{ _id: 'c1', name: 'Child', parentID: 'p1', isActive: false }])),
    });
    const dto = await svc(model).getCategoryById('p1');
    expect(dto).toEqual({
      _id: 'p1',
      name: 'Parent',
      parentID: null,
      isActive: true,
      children: [{ _id: 'c1', name: 'Child', parentID: 'p1', isActive: false }],
    });
  });

  it('getCategories("tree") nests children under parents', async () => {
    const flat = [
      { _id: 'p', name: 'P', parentID: null },
      { _id: 'c', name: 'C', parentID: 'p' },
    ];
    const model = modelMock({ find: jest.fn().mockReturnValue(query(flat)) });
    const tree = (await svc(model).getCategories('tree')) as {
      _id: string;
      children: { _id: string }[];
    }[];
    expect(tree).toHaveLength(1);
    expect(tree[0]._id).toBe('p');
    expect(tree[0].children[0]._id).toBe('c');
  });

  it('getCategories default filters out inactive (isActive $ne false)', async () => {
    const model = modelMock();
    await svc(model).getCategories();
    expect(model.find).toHaveBeenCalledWith({ isActive: { $ne: false } });
  });
});
