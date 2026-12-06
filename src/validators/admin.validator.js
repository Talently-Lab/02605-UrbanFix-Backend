function invalid(field, detail = 'Campo o valor no permitido.') {
  throw Object.assign(new Error('Revisá los campos indicados.'), {
    status: 400, type: '/problems/validation-error', errors: [{ field, detail }],
  });
}

function enumFields(input, definitions) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('body');
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(definitions, key) || !definitions[key].includes(value)) invalid(key);
    result[key] = value;
  }
  return result;
}

const validateUserFilters = query => enumFields(query, {
  role: ['CLIENT', 'TECHNICIAN', 'ADMIN'], accountStatus: ['ACTIVE', 'SUSPENDED'],
});
const validateRequestFilters = query => enumFields(query, { status: ['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] });
const validateNoFilters = query => enumFields(query, {});

function validateApproval(input) {
  const result = enumFields(input, { approvalStatus: ['APPROVED', 'REJECTED'] });
  if (!result.approvalStatus) invalid('approvalStatus');
  return result;
}

function validateSuspension(input) {
  if (input === undefined) return { confirmInProgressCancellation: false };
  const result = enumFields(input, { confirmInProgressCancellation: [true, false] });
  return { confirmInProgressCancellation: result.confirmInProgressCancellation ?? false };
}

module.exports = { validateUserFilters, validateRequestFilters, validateNoFilters, validateApproval, validateSuspension };
