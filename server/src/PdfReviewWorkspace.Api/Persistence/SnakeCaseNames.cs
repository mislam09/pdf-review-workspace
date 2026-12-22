using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace PdfReviewWorkspace.Api.Persistence;

/// <summary>
/// Gives columns, keys and indexes snake_case names. PostgreSQL folds unquoted names to lower
/// case, so with EF's default names every hand-written query would need quotes.
/// </summary>
public static class SnakeCaseNames
{
    /// <summary>Call after everything else is configured. Tables and explicitly named indexes keep their names.</summary>
    public static void Apply(ModelBuilder builder)
    {
        foreach (var entity in builder.Model.GetEntityTypes())
        {
            foreach (var property in entity.GetProperties())
            {
                property.SetColumnName(Convert(property.Name));
            }

            foreach (var key in entity.GetKeys())
            {
                key.SetName(Convert(key.GetName()!));
            }

            foreach (var foreignKey in entity.GetForeignKeys())
            {
                foreignKey.SetConstraintName(Convert(foreignKey.GetConstraintName()!));
            }

            foreach (var index in entity.GetIndexes())
            {
                index.SetDatabaseName(Convert(index.GetDatabaseName()!));
            }
        }
    }

    private static string Convert(string name) =>
        JsonNamingPolicy.SnakeCaseLower.ConvertName(name).Replace("__", "_", StringComparison.Ordinal);
}
